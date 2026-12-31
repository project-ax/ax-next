/** One topic: a heading for each thing in it, and what is known about that. */
import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceApi, WorkspaceApiError } from '@/lib/workspace-api';
import type { MemoryPages } from '@/lib/workspace-types';
import { savedAs } from '@/test-utils/memory';
import { freezeClock, thawClock } from '@/test-utils/time';
import { button, click, COMPANY, customers, dialog, fellside, lines, list, listed, pagesOf, press, renewal, row, SENTENCE, show, thing, times, topic, type } from './memory-pages-fixture';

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

describe('a topic that isn’t there', () => {
  it('says that nothing is, with the way back', async () => {
    answers(COMPANY);
    await show({ at: 'market' });
    expect(times(NOTHING_HERE)).toBe(1);
    await press('Back to Memory');
    expect(list('Topics')).toBeInTheDocument();
    // Its row isn't there either.
    expect(screen.getByRole('searchbox')).toHaveFocus();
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
    expect(listed('Fellside').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
    expect(screen.queryByRole('button', { name: '1 more' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'What Juniper told you' })).toBeNull();
    expect(screen.getByText('Forgotten.')).toHaveFocus();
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
    expect(listed('Harbor Dental').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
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
    expect(api.forgetMemory.mock.calls).toEqual([['a1', ['m3']]]);
  });
});
