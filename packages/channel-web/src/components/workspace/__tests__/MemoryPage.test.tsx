/** The Memory page: what an agent knows, by topic, and the search over all of it. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceApi, WorkspaceApiError } from '@/lib/workspace-api';
import type { FactMemoryPage, MemoryPages } from '@/lib/workspace-types';
import { savedAs } from '@/test-utils/memory';
import { freezeClock, thawClock } from '@/test-utils/time';
import {
  advice, button, click, COMPANY, customers, daysAgo, dialog, fellside, found, lines, list, listed, outage, pagesOf, press, renewal, row, search, searchField, seats, SENTENCE, settle, show, spare, thing, times, topic, type,
} from './memory-pages-fixture';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      readMemoryPages: vi.fn(),
      recallMemory: vi.fn(),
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
const finds = (...memories: Parameters<typeof found>[0][]) => api.recallMemory.mockResolvedValue({ statements: memories.map(found), degraded: [], visibility: 'personal' });
const refused = (status: number) => new WorkspaceApiError('/agents/a1/memory', status);

beforeEach(() => {
  freezeClock();
  vi.resetAllMocks();
  answers(COMPANY);
  finds();
  api.correctMemory.mockImplementation(savedAs('new'));
  api.uncorrectMemory.mockResolvedValue({ undone: true });
  api.forgetMemory.mockResolvedValue({ forgotten: true });
  api.unforgetMemory.mockResolvedValue({ restored: [] });
});
afterEach(thawClock);

const NOTHING_YET = 'Nothing yet';
const SORTING = 'Juniper is sorting what it remembers. The first time takes a few minutes. Search already finds everything.';
const CANT_SORT = 'Juniper can’t sort what it remembers right now. Search still finds everything.';
const NOT_SORTED = 'Juniper hasn’t sorted what it remembers yet. Search already finds everything.';
const NOTHING_HERE = 'Nothing to show here. Search finds everything Juniper remembers.';
const NOT_READ = 'We could not read these memories.';
const PAUSED = 'Juniper isn’t remembering anything new right now. An admin can switch it back on under Admin → AI model keys. What’s here still works.';
const LEFT_OUT = 'Drafts, reminders and personal details like health or pay aren’t listed here, but search finds them.';
const TELL = 'To add or change something, just tell Juniper.';
const SHARED = 'Shared by everyone who uses Juniper.';
const WAITING = '3 memories aren’t sorted yet. Search finds them.';
const ALL_WORDS = [NOTHING_YET, SORTING, CANT_SORT, NOT_SORTED, NOTHING_HERE, NOT_READ, PAUSED, SHARED, WAITING];

describe('what it says', () => {
  const states: [string, Partial<MemoryPages>, string][] = [
    ['it knows nothing', { topics: [], total: 0 }, NOTHING_YET],
    ['it sorts for the first time', { topics: [], total: 5, unsorted: 5, sorting: 'working' }, SORTING],
    ['it can’t sort', { topics: [], total: 5, unsorted: 3, sorting: 'stopped' }, CANT_SORT],
    ['nobody has started a sort', { topics: [], total: 5, unsorted: 3 }, NOT_SORTED],
    ['nothing waits, and nothing is for the page', { topics: [], total: 2 }, NOTHING_HERE],
    ['nothing waits, and it can’t sort', { topics: [], total: 2, sorting: 'stopped' }, NOTHING_HERE],
    ['some are still to be sorted', { unsorted: 3 }, WAITING],
    ['some are still to be sorted, and it is at it', { unsorted: 3, sorting: 'working' }, WAITING],
    ['one is still to be sorted', { unsorted: 1 }, '1 memory isn’t sorted yet. Search finds it.'],
  ];
  it.each(states)('%s', async (_when, over, words) => {
    answers({ ...COMPANY, ...over });
    await show();
    expect(times(words)).toBe(1);
    for (const other of ALL_WORDS) if (other !== words) expect(times(other), other).toBe(0);
    expect(screen.queryAllByRole('searchbox')).toHaveLength(over.total === 0 ? 0 : 1);
    expect(times(TELL)).toBe(over.total === 0 ? 0 : 1);
    expect(times(LEFT_OUT)).toBe(over.topics === undefined ? 1 : 0);
  });

  it('nothing yet, and how it comes to know something', async () => {
    answers(pagesOf([], { total: 0 }));
    await show();
    expect(times('Juniper picks things up as you talk. You can also just say “remember this”.')).toBe(1);
  });

  it('while it reads, rows are on their way and nothing is claimed', async () => {
    api.readMemoryPages.mockReturnValue(new Promise(() => {}));
    await show();
    expect(screen.getByRole('status')).toHaveTextContent('Reading what Juniper remembers');
    for (const words of ALL_WORDS) expect(times(words)).toBe(0);
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('it couldn’t be read, and Try again reads it', async () => {
    api.readMemoryPages.mockRejectedValueOnce(refused(503));
    await show();
    expect(times(NOT_READ)).toBe(1);
    await press('Try again');
    expect(times(NOT_READ)).toBe(0);
    expect(list('Topics')).toBeInTheDocument();
  });

  it('it isn’t learning, whatever else there is', async () => {
    await show({ memory: { factsExtraction: 'paused' } });
    expect(times(PAUSED)).toBe(1);
    expect(list('Topics')).toBeInTheDocument();
  });

  it('nothing sorted and no way to: no memory’s words, not even folded, for its owner either', async () => {
    answers(pagesOf([], { total: 5, unsorted: 5, sorting: 'stopped' }));
    await show();
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    expect(screen.getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Search']);
  });
});

describe('it asks again while it sorts', () => {
  const WORKING = pagesOf([], { total: 5, unsorted: 5, sorting: 'working' });
  const later = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
  beforeEach(() => {
    thawClock();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => void vi.useRealTimers());

  it('until there are topics', async () => {
    answers(WORKING);
    await show();
    answers(COMPANY);
    await vi.waitFor(() => later(5).then(() => expect(list('Topics')).toBeInTheDocument()));
    expect(times(SORTING)).toBe(0);
  });

  it('nobody answers any more: it says so, with the search still there, and Try again reads', async () => {
    answers(WORKING);
    await show();
    api.readMemoryPages.mockRejectedValue(refused(401));
    await vi.waitFor(() => later(5).then(() => expect(times(NOT_READ)).toBe(1)));
    expect(times(SORTING)).toBe(0);
    expect(searchField()).toBeInTheDocument();
    answers(COMPANY);
    await press('Try again');
    expect(times(NOT_READ)).toBe(0);
    expect(list('Topics')).toBeInTheDocument();
  });
});

it('knew nothing, and nobody answers what it knows after an Undo: it doesn’t say “nothing yet”', async () => {
  answers(pagesOf([], { total: 0, forgotten: [{ at: daysAgo(1), ids: ['z1'], thing: 'Quarry' }] }));
  await show();
  await press('Recently forgotten');
  api.readMemoryPages.mockRejectedValue(refused(403));
  await press('Undo forgetting: Everything about “Quarry”');
  expect(times(NOT_READ)).toBe(1);
  expect(times(NOTHING_YET)).toBe(0);
});

describe('up to eight lines', () => {
  const EIGHT = pagesOf([topic('goals', 'Goals and plans', lines(6)), customers]);

  it('are one list, in the order of the topics, without headings, with what is left in folds', async () => {
    answers(EIGHT);
    await show();
    const said = listed('What Juniper remembers').map((one) => one.textContent);
    expect(said).toEqual([...lines(6).map((one) => one.sentences[0]!.text), SENTENCE, 'Fellside note: renews in March']);
    expect(screen.queryByRole('list', { name: 'Topics' })).toBeNull();
    expect(screen.queryAllByRole('heading')).toEqual([]);
    expect(times(LEFT_OUT)).toBe(0);
    await press('1 more');
    expect(listed('1 more').map((one) => within(one).getByRole('button').textContent)).toEqual(['Fellside note: likes a call before noon']);
    await press('What Juniper told you');
    expect(listed('What Juniper told you')[0]).toHaveTextContent('Offer Fellside a credit.');
  });

  it('offer nothing on a whole thing, which has no heading here', async () => {
    answers(EIGHT);
    await show();
    await press(SENTENCE);
    expect(within(dialog()).getByRole('button', { name: 'Forget this' })).toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: /^Forget all of/ })).toBeNull();
  });

  it('nor does a search there', async () => {
    answers(pagesOf([customers]));
    finds(seats);
    await show();
    await search('seats');
    await press('Fellside note: dropped 40 seats');
    expect(within(dialog()).getByRole('button', { name: 'Forget this' })).toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: /^Forget all of/ })).toBeNull();
  });

  it('stay one list under somebody’s hand, also when there are nine by the second change', async () => {
    answers(EIGHT);
    await show();
    await press('Fellside note: renews in March');
    await press('Forget this');
    answers(pagesOf([topic('goals', 'Goals and plans', lines(9)), customers]));
    await press(SENTENCE);
    await press('Forget this');
    expect(listed('What Juniper remembers').at(-1)).toHaveTextContent(/^Forgotten\.Undo$/);
    expect(listed('What Juniper remembers')).toHaveLength(7);
    await press(/^Undo/);
    expect(button(SENTENCE)).toHaveFocus();
  });

  it('nine are by topic', async () => {
    answers(pagesOf([topic('goals', 'Goals and plans', lines(7)), customers]));
    await show();
    expect(listed('Topics')).toHaveLength(2);
    expect(times(SENTENCE)).toBe(0);
    expect(screen.queryByRole('button', { name: /more$|told you$/ })).toBeNull();
  });
});

describe('topics', () => {
  const many = (id: string, name: string, count: number, over = false) =>
    thing(id, name, [{ text: `About ${name}.`, memories: Array.from({ length: count }, (_, i) => row(`${id}-${i}`, `${i}`)) }], { over });

  it('say what is in them: the biggest first, what is finished last, four at most', async () => {
    answers(pagesOf([topic('customers', 'Customers and partners', [many('a', 'Ash', 1), many('b', 'Birch', 9, true), many('c', 'Cedar', 3), many('d', 'Doum', 2), many('e', 'Elm', 5)]), topic('goals', 'Goals and plans', lines(8))]));
    await show();
    expect(listed('Topics')[0]).toHaveTextContent('Customers and partnersElm, Cedar, Doum, Ash');
  });

  it('say only as many as fit in 60 characters', async () => {
    const long = 'A name that is quite long, forty letters';
    answers(pagesOf([topic('customers', 'Customers', [many('a', long, 3), many('b', 'Twenty letters long.', 2), many('c', 'Cedar', 1)]), topic('goals', 'Goals and plans', lines(8))]));
    await show();
    expect(long).toHaveLength(40);
    // 40 + 2 + 20 would be 62.
    expect(listed('Topics')[0]).toHaveTextContent(new RegExp(`^Customers${long}$`));
  });

  it.each([
    ['sixty', 'x'.repeat(47), true],
    ['sixty-one', 'x'.repeat(48), false],
  ])('%s characters', async (_n, name, fits) => {
    const things = ['Harbor Dent', name].map((one, i) => thing(`n${i}`, one, [{ memories: [row(`n${i}`, 'x')] }]));
    answers(pagesOf([topic('goals', 'Goals and plans', lines(8)), topic('customers', 'Customers and partners', things)]));
    await show();
    expect(times(`Harbor Dent, ${name}`)).toBe(fits ? 1 : 0);
  });

  it('name four things, though a fifth would fit', async () => {
    const things = ['A', 'B', 'C', 'D', 'E'].map((one) => thing(one, one, [{ memories: [row(`n${one}`, 'x')] }]));
    answers(pagesOf([topic('goals', 'Goals and plans', lines(8)), topic('customers', 'Customers and partners', things)]));
    await show();
    expect(listed('Topics')[1]).toHaveTextContent(/^Customers and partnersA, B, C, D$/);
  });

  it('no longer name a thing once all of it was forgotten, before anybody has answered since', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: ['m1', 'm2', 'm3', 'm4', 'm5'] });
    answers(pagesOf([topic('goals', 'Goals and plans', lines(8)), { ...customers, things: [fellside, many('h', 'Harbor', 1)] }]));
    await show();
    expect(listed('Topics')[1]).toHaveTextContent(/^Customers and partnersFellside, Harbor$/);
    await press('Customers and partners');
    await press(SENTENCE);
    await press('Forget all of “Fellside”');
    api.readMemoryPages.mockReturnValue(new Promise(() => {}));
    await press('Back to Memory');
    expect(listed('Topics')[1]).toHaveTextContent(/^Customers and partnersHarbor$/);
  });

  it('open, and coming back lands on the one that was open', async () => {
    await show();
    await press('Customers and partners');
    const title = screen.getByRole('heading', { level: 1, name: 'Customers and partners' });
    expect(title).toHaveFocus();
    await press('Back to Memory');
    expect(button('Customers and partners')).toHaveFocus();
    expect(api.readMemoryPages).toHaveBeenCalledTimes(1);
  });
});

describe('search', () => {
  it('the field has short words, whatever the agent is called, and a screen reader hears what it searches', async () => {
    await show({ agent: { name: 'Finance helper for the northern clinics' } });
    const field = screen.getByRole('searchbox', { name: 'Search everything Finance helper for the northern clinics remembers' });
    expect(field).toHaveAttribute('placeholder', 'Search memory');
  });

  it('runs when it is asked to, not at every letter, and shows only what it finds', async () => {
    finds(seats, row('x1', 'has a sore back', { aboutText: 'you', relation: 'health' }));
    await show();
    fireEvent.change(searchField(), { target: { value: ' seats ' } });
    await settle();
    expect(api.recallMemory).not.toHaveBeenCalled();
    expect(list('Topics')).toBeInTheDocument();
    await press('Search');
    expect(api.recallMemory.mock.calls).toEqual([['a1', { query: 'seats' }]]);
    const [first, second] = listed('Found');
    expect(first).toHaveTextContent(/^Fellside note: dropped 40 seatsCustomers and partners · Tue 12:00 PM/);
    // On no page: when, and no more.
    expect(second).toHaveTextContent(/^Health: has a sore backTue 12:00 PM/);
    expect(screen.queryByRole('list', { name: 'Topics' })).toBeNull();
    expect(times(TELL)).toBe(0);
  });

  it('shows twenty at most, each cut to a line or two', async () => {
    finds(...Array.from({ length: 30 }, (_, i) => row(`x${i}`, 'many words '.repeat(40))));
    await show();
    await search('words');
    expect(listed('Found')).toHaveLength(20);
    expect(within(listed('Found')[0]!).getByRole('button').textContent!.length).toBeLessThanOrEqual(151);
  });

  it('found nothing', async () => {
    await show();
    await search('Porto');
    expect(times('Juniper doesn’t remember anything about “Porto”.')).toBe(1);
    expect(screen.queryByRole('list', { name: 'Found' })).toBeNull();
  });

  it('is told to a screen reader: how many there are, or that there is nothing, and nothing after that', async () => {
    const said = () => screen.getAllByRole('status').map((one) => one.textContent).filter((words) => words !== '');
    finds(seats, renewal);
    await show();
    expect(said()).toEqual([]);
    await search('Fellside');
    expect(said()).toEqual(['2 memories found']);
    await press(/^Fellside note: dropped 40 seats/);
    await press('Forget this');
    expect(said().filter((words) => words!.includes('found'))).toEqual(['2 memories found']);
    finds(seats);
    await search('seats');
    expect(said()).toEqual(['1 memory found']);
    finds();
    await search('Porto');
    expect(said()).toEqual(['Nothing found']);
    fireEvent.change(searchField(), { target: { value: '' } });
    await settle();
    expect(said()).toEqual([]);
  });

  it('failed, and Try again searches for the same', async () => {
    api.recallMemory.mockRejectedValueOnce(refused(503));
    await show();
    await search('Porto');
    expect(times(NOT_READ)).toBe(1);
    finds(seats);
    await press('Try again');
    expect(api.recallMemory).toHaveBeenLastCalledWith('a1', { query: 'Porto' });
    expect(listed('Found')).toHaveLength(1);
  });

  it('says when it ran at half strength', async () => {
    api.recallMemory.mockResolvedValue({ statements: [found(seats)], degraded: ['embeddings'], visibility: 'personal' });
    await show();
    await search('seats');
    expect(times('Some search features are unavailable. Results may be incomplete.')).toBe(1);
  });

  it('an empty field ends it', async () => {
    finds(seats);
    await show();
    await search('seats');
    fireEvent.change(searchField(), { target: { value: '' } });
    await settle();
    expect(screen.queryByRole('list', { name: 'Found' })).toBeNull();
    expect(list('Topics')).toBeInTheDocument();
    await press('Search');
    expect(api.recallMemory).toHaveBeenCalledTimes(1);
  });

  it('an answer to the one before doesn’t replace the last one’s', async () => {
    let giveFirst!: (page: Awaited<ReturnType<typeof workspaceApi.recallMemory>>) => void;
    api.recallMemory.mockReturnValueOnce(new Promise((resolve) => (giveFirst = resolve)));
    await show();
    await search('seats');
    finds(renewal);
    await search('March');
    giveFirst({ statements: [found(seats)], degraded: [], visibility: 'personal' });
    await settle();
    expect(listed('Found').map((one) => within(one).getByRole('button').textContent)).toEqual(['Fellside note: renews in March']);
  });

  it('what it finds can be forgotten, all of its thing too, and the row says so', async () => {
    finds(seats, outage);
    api.forgetMemoryThing.mockResolvedValue({ ids: ['m1', 'm2', 'm3', 'm4', 'm5'] });
    await show();
    await search('Fellside');
    await press('Fellside note: dropped 40 seats');
    await press('Forget all of “Fellside”');
    expect(api.forgetMemoryThing.mock.calls).toEqual([['a1', 't-fell']]);
    expect(listed('Found').map((one) => one.textContent)).toEqual(['Forgotten. Juniper won’t remember anything new that mentions “Fellside” unless you ask.Undo']);
    expect(screen.getByText('Forgotten. Juniper won’t remember anything new that mentions “Fellside” unless you ask.')).toHaveFocus();
    // Not the one that was pressed: all of it comes back.
    await press('Undo forgetting: Everything about “Fellside”');
    expect(api.unforgetMemory.mock.calls).toEqual([['a1', ['m1', 'm2', 'm3', 'm4', 'm5']]]);
    expect(listed('Found')).toHaveLength(2);
    expect(button('Fellside note: dropped 40 seats')).toHaveFocus();
  });

  it('one that was corrected there goes too, when all of its thing is forgotten on another row', async () => {
    finds(seats, renewal);
    api.forgetMemoryThing.mockResolvedValue({ ids: ['new', 'm2', 'm3', 'm4', 'm5'] });
    await show();
    await search('Fellside');
    await press('Fellside note: dropped 40 seats');
    await type('Fellside dropped 45 seats.');
    answers(pagesOf([topic('goals', 'Goals and plans', lines(8)), { ...customers, things: [{ ...fellside, sentences: [{ memories: [renewal] }] }] }]));
    await press('Fellside note: renews in March');
    await press('Forget all of “Fellside”');
    expect(listed('Found').map((one) => one.textContent)).toEqual(['Forgotten. Juniper won’t remember anything new that mentions “Fellside” unless you ask.Undo']);
    await press(/^Undo/);
    expect(button('Fellside dropped 45 seats.')).toBeInTheDocument();
  });

  it('a date that can’t be read leaves the topic alone under it', async () => {
    finds({ ...renewal, when: 'soon' });
    await show();
    await search('March');
    expect(listed('Found').map((one) => one.textContent)).toEqual(['Fellside note: renews in MarchCustomers and partners']);
  });

  it('so does a day to come: that is what it is about, not when it was noted', async () => {
    finds({ ...renewal, when: '2027-02-26T00:00:00.000Z' }, row('x1', 'has a sore back', { aboutText: 'you', when: '2027-02-26T00:00:00.000Z' }));
    await show();
    await search('March');
    expect(listed('Found').map((one) => one.textContent)).toEqual(['Fellside note: renews in MarchCustomers and partners', 'Note: has a sore back']);
  });

  it('what the agent said itself has its topic, and no thing to forget', async () => {
    finds(advice);
    await show();
    await search('credit');
    expect(listed('Found').map((one) => one.textContent)).toEqual([expect.stringMatching(/^Offer Fellside a credit\.Customers and partners · /)]);
    await press('Offer Fellside a credit.');
    expect(within(dialog()).queryByRole('button', { name: /^Forget all of/ })).toBeNull();
  });

  it('one that is on no page has no thing to forget', async () => {
    finds(row('x1', 'has a sore back', { aboutText: 'you', relation: 'health' }));
    await show();
    await search('back');
    await press('Health: has a sore back');
    expect(within(dialog()).queryByRole('button', { name: /^Forget all of/ })).toBeNull();
  });

  it('once it is over, what was forgotten in it is gone from the page', async () => {
    finds(seats);
    await show();
    await search('seats');
    await press('Fellside note: dropped 40 seats');
    await press('Forget this');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(1);
    fireEvent.change(searchField(), { target: { value: '' } });
    await settle();
    expect(api.readMemoryPages).toHaveBeenCalledTimes(2);
  });
});

describe('a line', () => {
  beforeEach(() => answers(pagesOf([customers])));

  it('corrected: it has the new words and Undo, and Undo brings the old ones back', async () => {
    await show();
    await press(SENTENCE);
    await type('Fellside dropped 45 seats.');
    expect(api.correctMemory.mock.calls).toEqual([['a1', { ids: ['m1', 'm2'], value: 'Fellside dropped 45 seats.' }]]);
    expect(listed('What Juniper remembers')).toHaveLength(2);
    expect(button('Fellside dropped 45 seats.')).toHaveFocus();
    expect(times(SENTENCE)).toBe(0);
    await press('Undo fix: Fellside dropped 45 seats.');
    expect(button(SENTENCE)).toHaveFocus();
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });

  it('corrected twice: the second time it corrects what the first one saved', async () => {
    await show();
    await press(SENTENCE);
    await type('Fellside dropped 45 seats.');
    await press('Fellside dropped 45 seats.');
    expect(within(dialog()).getByRole('textbox')).toHaveValue('Fellside dropped 45 seats.');
    await type('Fellside dropped 50 seats.');
    expect(api.correctMemory).toHaveBeenLastCalledWith('a1', { ids: ['new'], value: 'Fellside dropped 50 seats.' });
    expect(button('Fellside dropped 50 seats.')).toHaveFocus();
  });

  it('forgotten: it says so in its place, and Undo brings it back', async () => {
    await show();
    await press(SENTENCE);
    await press('Forget this');
    expect(api.forgetMemory.mock.calls).toEqual([['a1', ['m1', 'm2'], { correctedToo: true }]]);
    expect(listed('What Juniper remembers')[0]).toHaveTextContent('Forgotten.Undo');
    expect(screen.getByText('Forgotten.')).toHaveFocus();
    await press(`Undo forgetting: ${SENTENCE}`);
    expect(api.unforgetMemory.mock.calls).toEqual([['a1', ['m1', 'm2']]]);
    expect(button(SENTENCE)).toHaveFocus();
  });

  it('in Safari, where a press with the mouse leaves nothing with the keyboard, Undo lands on it all the same', async () => {
    await show();
    await click(SENTENCE);
    await click('Forget this');
    await click(/^Undo/);
    expect(button(SENTENCE)).toHaveFocus();
  });

  it('and so does a Save', async () => {
    await show();
    await click(SENTENCE);
    fireEvent.change(within(dialog()).getByRole('textbox'), { target: { value: 'Fellside is back.' } });
    await click('Save');
    expect(button('Fellside is back.')).toHaveFocus();
  });

  it('and after an Undo that failed the keyboard goes from “Forgotten.” to the button', async () => {
    api.unforgetMemory.mockRejectedValue(refused(503));
    await show();
    await press(SENTENCE);
    await press('Forget this');
    expect(screen.getByText('Forgotten.')).toHaveFocus();
    fireEvent.click(button(/^Undo/));
    await settle();
    expect(button(/^Undo/)).toHaveFocus();
  });

  it('Undo can’t be pressed twice', async () => {
    api.unforgetMemory.mockReturnValue(new Promise(() => {}));
    await show();
    await press(SENTENCE);
    await press('Forget this');
    await press(/^Undo/);
    expect(button(/^Undo/)).toHaveAttribute('aria-busy', 'true');
  });

  it('a sentence is there in full, a memory with something under it is cut', async () => {
    const long = `Fellside ${'renews every seat '.repeat(10)}in May.`;
    answers(pagesOf([topic('customers', 'Customers and partners', [thing('t1', 'Fellside', [{ text: long, memories: [seats] }], { more: [row('long', long)] })])]));
    await show();
    expect(long.length).toBeGreaterThan(190);
    expect(button(long)).toBeInTheDocument();
    await press('1 more');
    expect(listed('1 more')[0]!.textContent).toMatch(/^Fellside renews .{100,150}…/);
  });

  it('whoever has gone on to the search field stays there', async () => {
    let done!: () => void;
    api.unforgetMemory.mockReturnValue(new Promise((resolve) => (done = () => resolve({ restored: [] }))));
    await show();
    await press(SENTENCE);
    await press('Forget this');
    await press(/^Undo/);
    searchField().focus();
    done();
    await settle();
    expect(button(SENTENCE)).toBeInTheDocument();
    expect(searchField()).toHaveFocus();
  });

  it('Undo failed: it says so, once, and can be tried again', async () => {
    api.unforgetMemory.mockRejectedValueOnce(refused(503));
    await show();
    await press(SENTENCE);
    await press('Forget this');
    await click(/^Undo/);
    expect(times('We couldn’t bring it back. Try again.')).toBe(1);
    expect(screen.getByText('Forgotten.')).toBeInTheDocument();
    expect(button(/^Undo/)).toHaveFocus();
    await press(/^Undo/);
    expect(times('We couldn’t bring it back. Try again.')).toBe(0);
    expect(button(SENTENCE)).toHaveFocus();
  });

  it('the next change ends the one before: its line goes, and only one Undo is offered', async () => {
    await show();
    await press(SENTENCE);
    await press('Forget this');
    answers(pagesOf([{ ...customers, things: [{ ...fellside, sentences: [{ memories: [renewal] }] }] }]));
    await press('Fellside note: renews in March');
    await press('Forget this');
    expect(listed('What Juniper remembers').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
  });

  it('somebody else changed it meanwhile: nothing is lost, and the page reads again once the dialog is closed', async () => {
    api.correctMemory.mockRejectedValue(refused(409));
    await show();
    await press(SENTENCE);
    await type('Mine.');
    expect(within(dialog()).getByRole('textbox')).toHaveValue('Mine.');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(1);
    answers(pagesOf([topic('customers', 'Customers and partners', [thing('t-fell', 'Fellside', [{ text: 'Fellside is back.', memories: [row('m9', 'back')] }])])]));
    await press('Cancel');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(2);
    expect(button('Fellside is back.')).toBeInTheDocument();
  });

  it('a Forget is refused in the same way', async () => {
    api.forgetMemory.mockRejectedValue(refused(409));
    await show();
    await press(SENTENCE);
    await press('Forget this');
    await press('Cancel');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(2);
  });

  it('the line went away with it: the keyboard goes to the search', async () => {
    api.forgetMemory.mockRejectedValue(refused(409));
    await show();
    await press(SENTENCE);
    await press('Forget this');
    answers(pagesOf([topic('goals', 'Goals and plans', lines(3))]));
    await press('Cancel');
    await waitFor(() => expect(searchField()).toHaveFocus());
  });

  it('it still reads again when the next try fails for another reason', async () => {
    api.correctMemory.mockRejectedValue(refused(409));
    api.forgetMemory.mockRejectedValue(refused(503));
    await show();
    await press(SENTENCE);
    await type('Mine.');
    await press('Forget this');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(2);
    await press('Cancel');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(3);
  });

  it('but not when the next try works, which has read before it: that has its Undo', async () => {
    api.correctMemory.mockRejectedValue(refused(409));
    await show();
    await press(SENTENCE);
    await type('Mine.');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(1);
    await press('Forget this');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(2);
    expect(button(/^Undo/)).toBeInTheDocument();
  });

  it('closed without a change, or after one that only failed, it reads nothing', async () => {
    api.correctMemory.mockRejectedValue(refused(503));
    await show();
    await press(SENTENCE);
    await press('Cancel');
    await press(SENTENCE);
    await type('Mine.');
    await press('Cancel');
    expect(api.readMemoryPages).toHaveBeenCalledTimes(1);
  });

  it('is text, whatever is in it', async () => {
    const nasty = '<img src=x onerror="alert(1)"> see [this](https://example.com) and https://example.com';
    answers(pagesOf([topic('customers', nasty, [thing('t', nasty, [{ text: nasty, memories: [row('m1', nasty)] }])])]));
    await show();
    expect(button(nasty)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('recently forgotten', () => {
  const at = daysAgo(3);
  const FORGOTTEN: MemoryPages['forgotten'] = [
    { at, ids: ['f1', 'f2'], thing: 'Harbor Dental' },
    { at, ids: ['f3'], text: 'Harbor renews in May.' },
    { at, ids: ['f4'], memory: row('f4', 'wants a demo', { aboutText: 'Harbor' }) },
    { at, ids: ['f5'] },
  ];
  const open = async (over: Partial<MemoryPages> = {}) => {
    answers({ ...COMPANY, forgotten: FORGOTTEN, ...over });
    await show();
    await press('Recently forgotten');
  };

  it('lists each with the day it was forgotten, and what happens to them', async () => {
    await open();
    expect(times('Juniper no longer uses these. They’re deleted for good after 30 days. The chats they came from stay.')).toBe(1);
    const said = listed('Recently forgotten').map((one) => one.textContent);
    for (const [i, words] of ['Everything about “Harbor Dental”', 'Harbor renews in May.', 'Harbor note: wants a demo', 'A memory that wasn’t on this page'].entries()) {
      expect(said[i]).toMatch(new RegExp(`^${words}Mon 12:00 PM`));
    }
  });

  it('is there when nothing else is left, and not at all when nothing was forgotten', async () => {
    await open({ topics: [], total: 0 });
    expect(times(NOTHING_YET)).toBe(1);
    expect(listed('Recently forgotten')).toHaveLength(4);
  });

  it('nothing was forgotten: no fold', async () => {
    await show();
    expect(screen.queryByRole('button', { name: 'Recently forgotten' })).toBeNull();
  });

  it('Undo brings one back, and what is there now is read', async () => {
    await open();
    answers({ ...COMPANY, forgotten: FORGOTTEN.slice(1) });
    await click('Undo forgetting: Everything about “Harbor Dental”');
    expect(api.unforgetMemory.mock.calls).toEqual([['a1', ['f1', 'f2']]]);
    expect(listed('Recently forgotten')).toHaveLength(3);
    await waitFor(() => expect(button('Recently forgotten')).toHaveFocus());
  });

  it('Undo brings back the one it stands on, not the first', async () => {
    await open();
    await click('Undo forgetting: Harbor renews in May.');
    await click('Undo forgetting: Harbor note: wants a demo');
    expect(api.unforgetMemory.mock.calls).toEqual([['a1', ['f3']], ['a1', ['f4']]]);
  });

  it('is there under a search that found nothing, and what it brings back is searched for again', async () => {
    answers({ ...COMPANY, forgotten: FORGOTTEN });
    await show();
    await search('Harbor');
    expect(times('Juniper doesn’t remember anything about “Harbor”.')).toBe(1);
    expect(screen.queryByRole('list', { name: 'Topics' })).toBeNull();
    await press('Recently forgotten');
    finds(row('f3', 'renews in May', { aboutText: 'Harbor' }));
    answers({ ...COMPANY, forgotten: FORGOTTEN.slice(0, 1) });
    await press('Undo forgetting: Harbor renews in May.');
    expect(api.unforgetMemory.mock.calls).toEqual([['a1', ['f3']]]);
    expect(api.recallMemory.mock.calls).toEqual([['a1', { query: 'Harbor' }], ['a1', { query: 'Harbor' }]]);
    expect(listed('Found')).toHaveLength(1);
    expect(times('doesn’t remember anything')).toBe(0);
    await waitFor(() => expect(button('Recently forgotten')).toHaveFocus());
  });

  it('is there below what a search found, and stays open while what it brings back is searched for', async () => {
    finds(seats);
    answers({ ...COMPANY, forgotten: FORGOTTEN });
    await show();
    await search('Harbor');
    expect(list('Found').compareDocumentPosition(button('Recently forgotten'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await press('Recently forgotten');
    let answer = (_page: FactMemoryPage) => {};
    api.recallMemory.mockReturnValue(new Promise((done) => (answer = done)));
    answers({ ...COMPANY, forgotten: FORGOTTEN.slice(1) });
    await press('Undo forgetting: Everything about “Harbor Dental”');
    expect(api.recallMemory.mock.calls).toEqual([['a1', { query: 'Harbor' }], ['a1', { query: 'Harbor' }]]);
    expect(screen.queryByRole('list', { name: 'Found' })).toBeNull();
    expect(listed('Recently forgotten')).toHaveLength(3);
    await waitFor(() => expect(button('Recently forgotten')).toHaveFocus());
    await act(async () => answer({ statements: [seats, row('f1', 'signed')].map(found), degraded: [] }));
    expect(listed('Found')).toHaveLength(2);
    expect(listed('Recently forgotten')).toHaveLength(3);
    expect(button('Recently forgotten')).toHaveFocus();
  });

  it('the last one brought back under a search: the keyboard goes to the search', async () => {
    finds(seats);
    answers({ ...COMPANY, forgotten: FORGOTTEN.slice(3) });
    await show();
    await search('seats');
    await press('Recently forgotten');
    answers(COMPANY);
    await press(/^Undo/);
    expect(screen.queryByRole('button', { name: 'Recently forgotten' })).toBeNull();
    await waitFor(() => expect(searchField()).toHaveFocus());
  });

  it('never for who isn’t told of it, whatever the search found', async () => {
    for (const memories of [[seats], []]) {
      finds(...memories);
      answers({ ...COMPANY, shared: true, canChange: false });
      await show({ own: true });
      await search('Porto');
      expect(screen.queryByRole('button', { name: 'Recently forgotten' })).toBeNull();
      cleanup();
    }
  });

  it('the last one takes the fold with it, and the keyboard goes to the search', async () => {
    await open({ forgotten: FORGOTTEN.slice(3) });
    answers(COMPANY);
    await press(/^Undo/);
    expect(screen.queryByRole('button', { name: 'Recently forgotten' })).toBeNull();
    await waitFor(() => expect(searchField()).toHaveFocus());
  });

  it('it failed: the row says so, and stays', async () => {
    api.unforgetMemory.mockRejectedValue(refused(503));
    await open();
    await click('Undo forgetting: Harbor renews in May.');
    expect(within(listed('Recently forgotten')[1]!).getByText('We couldn’t bring it back. Try again.')).toBeInTheDocument();
    expect(times('We couldn’t bring it back. Try again.')).toBe(1);
    expect(button('Undo forgetting: Harbor renews in May.')).toHaveFocus();
  });
});

describe('what is there again is found again', () => {
  const NOT_FOUND = /doesn’t remember anything about/;
  const back = row('x1', 'has a sore back', { aboutText: 'you', relation: 'health' });
  const aside = row('aside', 'is in talks to be bought');
  const none = async () => {
    fireEvent.change(searchField(), { target: { value: '' } });
    await settle();
  };
  /** Forgotten, and then taken back under "Recently forgotten". */
  async function takeBack(forgotten: MemoryPages['forgotten'][number], leave: () => Promise<void>) {
    answers({ ...COMPANY, forgotten: [forgotten] });
    await leave();
    await press('Recently forgotten');
    answers(COMPANY);
    await press(/^Undo/);
    expect(api.unforgetMemory.mock.calls).toEqual([['a1', forgotten.ids]]);
  }

  it.each([
    ['one that is on no page', back, 'Health: has a sore back'],
    ['one of the two that a sentence stands on', seats, 'Fellside note: dropped 40 seats'],
  ])('%s', async (_which, memory, words) => {
    finds(memory);
    await show();
    await search('it');
    await press(words);
    await press('Forget this');
    await takeBack({ at: daysAgo(0), ids: [memory.id], memory }, none);
    await search('it');
    expect(document.body).not.toHaveTextContent(NOT_FOUND);
    expect(button(words)).toBeInTheDocument();
  });

  it('all of a thing, with one that no page listed', async () => {
    const ids = ['m1', 'm2', 'm3', 'm4', 'm5', 'aside'];
    api.forgetMemoryThing.mockResolvedValue({ ids });
    await show();
    await press('Customers and partners');
    await press(SENTENCE);
    await press('Forget all of “Fellside”');
    await takeBack({ at: daysAgo(0), ids, thing: 'Fellside' }, () => press('Back to Memory'));
    finds(seats, outage, aside);
    await search('Fellside');
    expect(listed('Found')).toHaveLength(3);
  });

  it('also when somebody took it back elsewhere', async () => {
    finds(back);
    await show();
    await search('back');
    await press('Health: has a sore back');
    await press('Forget this');
    finds();
    await search('back');
    expect(document.body).toHaveTextContent(NOT_FOUND);
    finds(back);
    await search('back');
    expect(button('Health: has a sore back')).toBeInTheDocument();
  });
});

describe('an agent that others use too', () => {
  it('says so to who can change it', async () => {
    answers({ ...COMPANY, shared: true });
    await show();
    expect(times(SHARED)).toBe(1);
    expect(times(TELL)).toBe(1);
  });

  it('on a page of its own for who can’t: whose it is, and nothing to press but the way on', async () => {
    const onBack = vi.fn();
    answers({ ...COMPANY, shared: true, canChange: false });
    finds(seats);
    await show({ own: true, agent: { access: 'audience', sharedBy: 'Noor Haddad' }, onBack });
    expect(screen.getByRole('heading', { level: 1, name: 'Memory' })).toBeInTheDocument();
    expect(times(`${SHARED} Noor Haddad can change it.`)).toBe(1);
    expect(times(TELL)).toBe(0);
    expect(times(LEFT_OUT)).toBe(1);
    await search('seats');
    expect(within(list('Found')).queryAllByRole('button')).toEqual([]);
    expect(listed('Found')).toHaveLength(1);
    await press('Back to Juniper');
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it.each([null, undefined])('nobody’s name is known (%s)', async (sharedBy) => {
    answers({ ...COMPANY, shared: true, canChange: false });
    await show({ own: true, agent: { access: 'audience', ...(sharedBy === undefined ? {} : { sharedBy }) } });
    expect(times(`${SHARED} Only its owners can change it.`)).toBe(1);
  });

  it('a short list isn’t pressable for them either', async () => {
    answers({ ...pagesOf([customers]), shared: true, canChange: false });
    await show({ own: true });
    expect(within(list('What Juniper remembers')).queryAllByRole('button')).toEqual([]);
    await press('What Juniper told you');
    expect(listed('What Juniper told you')[0]).toHaveTextContent(advice.value);
    expect(within(list('What Juniper told you')).queryAllByRole('button')).toEqual([]);
    await press('1 more');
    expect(listed('1 more')[0]).toHaveTextContent(spare.value);
  });
});
