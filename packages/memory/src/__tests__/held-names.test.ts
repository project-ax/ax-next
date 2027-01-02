import { describe, expect, it } from 'vitest';

import { hideNames, namesOf, saysOneOf } from '../held-names.js';
import { keyedHide } from './forgotten-pairs.js';

const hide = keyedHide('names');
const memory = (says: string) => {
  const [about, relation, value] = says.split(' | ');
  return { about: about!, relation: relation!, value: value! };
};
interface Known { gone?: string[]; stays?: string[]; headings?: string[] }
const named = (name: string, { gone = [], stays = [], headings = [] }: Known = {}) =>
  namesOf({ name, gone: gone.map(memory), stays: stays.map(memory), headings });
/** "harrowgate (capital)" counts in a value only when it is written like a name. */
const called = (name: string, known?: Known) => named(name, known).map(({ words, needsCapital }) => words.join(' ') + (needsCapital ? ' (capital)' : ''));
const isHeld = (name: string, known: Known, says: string) => saysOneOf(memory(says), hideNames(named(name, known), hide), hide);

const HARROWGATE = ['user:me | works_with | Harrowgate Foods, a customer', 'harrowgate_foods | contact_is | Ines Calloway', 'Ines Calloway | role | Contact at Harrowgate Foods'];

describe('what a thing is called', () => {
  it.each<[string, Known, string[]]>([
    ['Harrowgate Foods', { gone: HARROWGATE }, ['harrowgate food', 'harrowgate (capital)']],
    ['Lantern project', { gone: ['lantern_project | due | in May'] }, ['lantern project', 'lantern (capital)']],
    ["St Orrin's", { gone: ['st_orrins_hospice | uses | rotating PINs'] }, ['st orrin', 'orrin (capital)']],
    // One of its memories is filed under the short form.
    ['Harrow deal', { gone: ['harrow | plan | a takeover'] }, ['harrow deal', 'harrow (capital)']],
    ['Porto offsite', { gone: ['porto_travel | booked | flights on Monday'] }, ['porto offsite', 'porto (capital)']],
    // Its own memories write it small.
    ['Cello', { gone: ['user:me | plays | cello in the evenings'] }, ['cello']],
    ['Bloom', { gone: ['user:me | works_with | Bloom, a florist'] }, ['bloom (capital)']],
    // A file name says nothing about how the name is written.
    ['Fellside Trust', { gone: ['fellside | ran | fellside_sync_v2.sql on fellside.example'] }, ['fellside trust', 'fellside (capital)']],
    ['IT', {}, ['IT (capital)']],
  ])('%s', (name, known, names) => expect(called(name, known)).toEqual(names));

  it.each<[string, Known, string]>([
    ['an ordinary word elsewhere', { stays: ['user:me | drinks | green tea'] }, 'Green Valley Farms'],
    ['another heading has it', { headings: ['Harrowgate renewal'] }, 'Harrowgate Foods'],
    ['a month', {}, 'May Partners'],
    ['a word that begins many names', {}, 'New Leaf'],
    ['half a name', {}, 'Mid-Harle'],
    ['an owner', {}, "Theo's sync script"],
    ['a code', {}, 'ORB-1184'],
    ['a description', { gone: ['user:me | wrote | the three-year plan'] }, 'Three-year plan'],
  ])('no short form: %s', (_why, known, name) => expect(named(name, known)).toHaveLength(1));

  it.each(['The', '—', ''])('"%s" is no name', (name) => expect(named(name)).toEqual([]));
});

describe('whether a memory says it', () => {
  it.each([
    'harrowgate_foods | contract_renews_on | March 14',
    'Harrowgate Foods | pays | £48,000',
    'user:me | invoices | HARROWGATE FOODS monthly',
    'user:me | has_call_with | Harrowgate on Thursday',
    'user:me | knows | Harrowgate’s new depot',
    'assistant | stated_harrowgate_foods_renewal | March 14',
    'lantern | moves | Harrow Gate Foods to the portal',
    'user:me | reads | harrowgatefoods.example',
    'user:me | met | Hárrowgate Foods',
    'user:me | met | Harrow\u200bgate Foods',
    'harrowgate | opens | a depot in Selby',
  ])('%s', (says) => expect(isHeld('Harrowgate Foods', { gone: HARROWGATE }, says)).toBe(true));

  it.each([
    'user:me | lives_on | Harrow Road',
    'user:me | buys | foods for the office',
    // The limits: a contact, initials, a misspelling.
    'ines_calloway | ill_since | May',
    'hgf | wants | invoices split by depot',
    'user:me | met | Harowgate Foods',
  ])('not: %s', (says) => expect(isHeld('Harrowgate Foods', { gone: HARROWGATE }, says)).toBe(false));

  it.each<[string, string, string, boolean]>([
    ['Bloom', 'user:me | works_with | Bloom, a florist', 'user:me | ordered | flowers from Bloom', true],
    ['Bloom', 'user:me | works_with | Bloom, a florist', 'bloom | opens | on Sunday', true],
    ['Bloom', 'user:me | works_with | Bloom, a florist', 'user:me | grows | roses, in full bloom', false],
    ['Cello', 'user:me | plays | cello in the evenings', 'user:me | plays | cello on Thursdays', true],
    ['IT', 'user:me | asked | IT for a laptop', 'user:me | waits_for | the laptop from IT', true],
    ['IT', 'user:me | asked | IT for a laptop', 'user:me | wants | it by Friday', false],
    ['IT', 'user:me | asked | IT for a laptop', 'it_contract | ends | It ends in May', false],
    ['US launch', 'user:me | plans | the US launch', 'us_launch | moved_to | May', true],
    ['US launch', 'user:me | plans | the US launch', 'user:me | told | us the launch is late', false],
    ['山田商事', 'user:me | works_with | 山田商事', 'user:me | met | 山田商事', true],
    // Whoever speaks, or the agent, is nobody's name.
    ['User research', 'user:me | leads | user research', 'user:me | lives_in | Leeds', false],
    ['User research', 'user:me | leads | user research', 'assistant | told_user | the plan', false],
  ])('%s, known from "%s": "%s" is %s', (name, known, says, held) => expect(isHeld(name, { gone: [known] }, says)).toBe(held));
});
