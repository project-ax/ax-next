import { describe, expect, it } from 'vitest';

import { hideNames, namesOf, peopleOf, piecesOf, saysAName, type HiddenNames } from '../held-names.js';
import type { TwinCandidate } from '../twins.js';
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
const saysOneOf = (said: TwinCandidate, names: HiddenNames) => saysAName(piecesOf(said, names.most, hide), names);
const isHeld = (name: string, known: Known, says: string) => saysOneOf(memory(says), hideNames(named(name, known), hide));

const HARROWGATE = ['user:me | works_with | Harrowgate Foods, a customer', 'harrowgate_foods | contact_is | Ines Calloway', 'Ines Calloway | role | Contact at Harrowgate Foods'];

describe('what a thing is called', () => {
  it.each<[string, Known, string[]]>([
    ['Harrowgate Foods', { gone: HARROWGATE }, ['harrowgate food', 'harrowgate (capital)']],
    ['Lantern project', { gone: ['lantern_project | due | in May'] }, ['lantern project', 'lantern (capital)']],
    ["St Orrin's", { gone: ['st_orrins_hospice | uses | rotating PINs'] }, ['st orrin', 'orrin (capital)', 'orrins (capital)']],
    // One of its memories is filed under the short form.
    ['Harrow deal', { gone: ['harrow | plan | a takeover'] }, ['harrow deal', 'harrow (capital)']],
    ['Porto offsite', { gone: ['porto_travel | booked | flights on Monday'] }, ['porto offsite', 'porto (capital)']],
    // "Met Harrow Group on Monday", and `theharrowgroup.com`.
    ['The Harrow Group', {}, ['the harrow group', 'harrow group']],
    ['An Orbell Shop', {}, ['an orbell shop', 'orbell shop']],
    // With one word after it that would be a word like any other.
    ['The Harrow', {}, ['the harrow']],
    ['A team', {}, ['a team']],
    ['Theo Marsh', {}, ['theo marsh', 'theo (capital)']],
    // Its own memories write it small.
    ['Cello', { gone: ['user:me | plays | cello in the evenings'] }, ['cello']],
    // Only its own: what the others say doesn't make it an ordinary word.
    ['Bloom', { gone: ['user:me | works_with | Bloom, a florist'], stays: ['user:me | grows | roses in full bloom'] }, ['bloom (capital)']],
    // Nobody gives them a capital in a sentence, whatever they are filed under.
    ['Mum', { gone: ['user_mum | prefers_cuisine | South Indian food'] }, ['mum']],
    ['Mum', { gone: ['mum | prefers_cuisine | South Indian food'] }, ['mum']],
    ['Grandparents', {}, ['grandparent']],
    // The label says that it is somebody of the person's own.
    ['Landlord', { gone: ['user_landlord | raises | the rent in March'] }, ['landlord']],
    ['Dentist', { gone: ["user's dentist | has_address | Selby Road"], stays: ['user:me | has | Dentist at 9 on Friday'] }, ['dentist']],
    ['Zahnärztin', { gone: ['user_zahnärztin | sitzt_in | Selby'] }, ['zahnarztin']],
    ['Landlord', { gone: ['landlord | raises | the rent in March'] }, ['landlord (capital)']],
    ['Landlord', { gone: ['user_landlord_office | opens | at 9'] }, ['landlord (capital)']],
    // But it can be a user called Theo too. Then some text has the capital. And this is the person, not somebody of theirs.
    ['Theo', { gone: ['user_theo | role | support lead'], stays: ['user:me | works_with | Noor and Theo'] }, ['theo (capital)']],
    ['Bloom', { gone: ['user_bloom | role | florist', 'user:me | orders_from | the florist Bloom'] }, ['bloom (capital)']],
    ['Theo', { gone: ['user:theo | role | support lead'] }, ['theo (capital)']],
    // A company that begins with one is still written like a name.
    ['Brother Printers', {}, ['brother printer', 'brother (capital)']],
    // It never has a capital.
    ['iPhone', { gone: ['iphone | model | 15 Pro'] }, ['iphone']],
    ['k8s', { gone: ['k8s | runs | in Leeds'] }, ['k8s']],
    ['Harrowgate Foods', { headings: ['Harrowgate Foods renewal'] }, ['harrowgate food', 'harrowgate (capital)']],
    // A file name says nothing about how the name is written.
    ['Fellside Trust', { gone: ['fellside | ran | fellside_sync_v2.sql on fellside.example'] }, ['fellside trust', 'fellside (capital)']],
    ['IT', {}, ['IT (capital)']],
    // Georgian letters count as small ones, and have no capitals.
    ['ოქრო', {}, ['ოქრო (capital)']],
    ['राम परियोजना', { gone: ['राम | is | late'] }, ['राम परियोजना', 'राम (capital)']],
    // A code keeps its "s".
    ['AB1s rollout', {}, ['ab1s rollout']],
    // Whoever speaks is no name for it, and neither is a word that stands beside many names.
    ['User research', { gone: ['user | leads | the interviews'] }, ['user research']],
    ['Lantern project', { gone: ['project | due | in May'] }, ['lantern project', 'lantern (capital)']],
    // "Mar" is a month. And run together, a word keeps its "s".
    ['Mars Foods', {}, ['mar food', 'mars food', 'mars (capital)']],
    // Small words make a label longer than the name.
    ['Leeds Bank', { gone: ['bank_of_leeds | opens | in May'] }, ['leed bank', 'leeds bank', 'bank of leed', 'leeds (capital)']],
    // Twice as many words and two more, and no longer.
    ['Ab Cd', { gone: [`${'ab_cd_'.repeat(3)} | is | late`] }, ['ab cd', 'ab cd ab cd ab cd', 'ab (capital)']],
    ['Ab Cd', { gone: [`${'ab_cd_'.repeat(3)}ab | is | late`] }, ['ab cd', 'ab (capital)']],
    // Labels without a word in them. The heart ends in a mark that `isCalledBy` takes for one.
    ['\u2764\uFE0F Home', { gone: ['\u2764\uFE0F | is | late', '— | is | late', '_ | is | late', '\u{1F3BB} | is | late'] }, ['home (capital)']],
  ])('%s', (name, known, names) => expect(called(name, known)).toEqual(names));

  it.each<[string, Known, string]>([
    ['an ordinary word elsewhere', { stays: ['user:me | drinks | green tea'] }, 'Green Valley Farms'],
    ['another heading has it', { headings: ['Harrowgate renewal'] }, 'Harrowgate Foods'],
    ['a month', {}, 'May Partners'],
    ['another month', {}, 'August Orbell'],
    ['a short month', {}, 'Jan Orbell'],
    ['a day', {}, 'Friday Orbell'],
    ['a short day', {}, 'Sun Valley Solar'],
    ['a longer short day', {}, 'Thurs Club'],
    ['days', {}, 'Mondays Book Club'],
    ['a title in the plural', {}, 'Saints Rugby'],
    ['a word that begins many names', {}, 'New Leaf'],
    ['another opener', {}, 'South Harrow'],
    ['a small word', {}, 'Our Harrow Trust'],
    ['a small word that ends in "s"', {}, 'This Week'],
    ['a second title', {}, 'Prof. Dr. Harle'],
    ['half a name', {}, 'Mid-Harle'],
    ['an owner', {}, "Theo's sync script"],
    ['an owner, all in capitals', {}, "Theo's Sync Script"],
    ['a code', {}, 'ORB-1184'],
    ['a word, and a code', {}, 'Harrow Q3'],
    ['one letter', { gone: ['x | is | late'] }, 'X team'],
    ['one letter and its vowel sign', { gone: ['की | is | late'] }, 'की दुकान'],
    ['a letter and a digit', { gone: ['q3 | is | late'] }, 'Q3 plan'],
    ['its label has the next word too', { gone: ['kitchen_renovation | starts | in May'] }, 'Kitchen renovation'],
    ['its own memories write it small', { gone: ['user:me | plans | a birthday party'] }, 'Birthday Party'],
    ['a script without capitals', {}, '주식회사 한빛'],
    // 61 words, and a label of 91: one of these letters is several words.
    ['a label of more than 64 words', { gone: [`${'\uFDFA'.repeat(30)} | is | late`] }, '\uFDFA'.repeat(20)],
    ['a description', { gone: ['user:me | wrote | the three-year plan'] }, 'Three-year plan'],
  ])('no short form: %s', (_why, known, name) => {
    const [whole, ...more] = named(name, known).map(({ words }) => words.length);
    expect(more.filter((length) => length !== whole)).toEqual([]);
  });

  // The last one has 181 words.
  it.each(['The', '—', '', '\uFDFA'.repeat(60)])('"%s" is no name', (name) => expect(named(name)).toEqual([]));
});

describe('whether a memory says it', () => {
  it('takes no longer for a label that says the name again and again', () => {
    const names = hideNames(named('Q Z', { gone: [`${'q_z_'.repeat(256)} | is | late`] }), hide);
    const value = Array.from({ length: 2730 }, (_, i) => (i % 900).toString(36).padStart(2, '0')).join(' ');
    const began = process.cpuUsage();
    expect(saysOneOf({ about: 'user:me', relation: 'said', value }, names)).toBe(false);
    const { user, system } = process.cpuUsage(began);
    expect((user + system) / 1000).toBeLessThan(2_500);
  });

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
    'user:me | met | Harrow\u200bgate on Thursday',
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
    ['Mum', 'user_mum | prefers_cuisine | South Indian food', "user:me | plans | his mum's 70th birthday", true],
    ['Landlord', 'user_landlord | raises | the rent in March', 'user:me | pays | the landlord on Fridays', true],
    ['IT', 'user:me | asked | IT for a laptop', 'user:me | waits_for | the laptop from IT', true],
    ['IT', 'user:me | asked | IT for a laptop', 'user:me | wants | it by Friday', false],
    ['IT', 'user:me | asked | IT for a laptop', 'it_contract | ends | It ends in May', false],
    ['US launch', 'user:me | plans | the US launch', 'us_launch | moved_to | May', true],
    ['US launch', 'user:me | plans | the US launch', 'user:me | told | us the launch is late', false],
    ['IT', 'user:me | asked | IT for a laptop', 'user:me | waits_for | the laptop from ＩＴ', true],
    ['iPhone', 'iphone | model | 15 Pro', 'user:me | sells | their iPhone', true],
    ['n8n', 'n8n | runs | the nightly sync', 'user:me | restarts | n8n on Mondays', true],
    ['Lentils', 'user:me | cooks | lentils on Fridays', 'user:me | burned | the lentils', true],
    // Many leave out the apostrophe, and an address has to.
    ["Orbell's", "user:me | eats_at | Orbell's", 'user:me | ate | at Orbells', true],
    ["Orbell's Bakery", "user:me | eats_at | Orbell's Bakery", 'user:me | reads | orbellsbakery.example', true],
    ['Andreas Orbell', 'user:me | knows | Andreas Orbell', 'user:me | writes_to | andreasorbell@vexley.example', true],
    // Accents don't matter, and neither does a mark that only says how to draw it. A vowel sign does.
    ['José', 'user:me | knows | José', 'user:me | met | Jose', true],
    ['Lot 1', 'user:me | bid_on | Lot 1', 'user:me | sold | Lot 1\uFE0F\u20E3', true],
    ['राम', 'user:me | knows | राम', 'user:me | met | राम', true],
    ['राम', 'user:me | knows | राम', 'user:me | visited | रोम', false],
    ['パリ', 'user:me | visited | パリ', 'user:me | bought | ハリ', false],
    // Two people. The "s" of an owner is another one.
    ['Andreas', 'user:me | knows | Andreas', 'user:me | met | Andrea in Leeds', false],
    ['Andreas', 'user:me | knows | Andreas', 'user:me | likes | Andreas’s flat', true],
    ['Luca Orbell', 'user:me | knows | Luca Orbell', 'user:me | met | Lucas in Leeds', false],
    ['Luca Orbell', 'user:me | knows | Luca Orbell', "user:me | likes | Luca's flat", true],
    ['Andreas', 'user:me | knows | Andreas', 'andreas | lives_in | Leeds', true],
    ['Andreas', 'user:me | knows | Andreas', 'andrea | lives_in | Leeds', false],
    // A label has no apostrophe, so there it can be either.
    ['Noor', 'user:me | knows | Noor', 'noors_team | meets | on Fridays', true],
    ['Luca Orbell', 'user:me | knows | Luca Orbell', 'lucas | lives_in | Leeds', true],
    ['山田商事', 'user:me | works_with | 山田商事', 'user:me | met | 山田商事', true],
    ['주식회사 한빛', 'user:me | works_with | 주식회사 한빛', 'user:me | met | 주식회사 한빛', true],
    ['주식회사 한빛', 'user:me | works_with | 주식회사 한빛', 'user:me | met | 주식회사 가온', false],
    // Whoever speaks, or the agent, is nobody's name.
    ['User research', 'user:me | leads | user research', 'user:me | lives_in | Leeds', false],
    ['User research', 'user:me | leads | user research', 'assistant | told_user | the plan', false],
    ['User Research', 'user:me | leads | User Research', 'user:me | lives_in | Leeds', false],
    ['Assistant Manager', 'user:me | is | Assistant Manager', 'assistant | recommended | an early start', false],
    // A shared page says "someone" for a stored "you".
    ['Someone', 'you | likes | tea', 'user:me | met | Someone from Leeds', true],
    ['Someone', 'you | likes | tea', 'you | likes | oolong', false],
    // A Cyrillic letter that looks the same.
    ['Harrowgate', 'harrowgate | is | late', 'user:me | met | H\u0430rrowgate', false],
  ])('%s, known from "%s": "%s" is %s', (name, known, says, held) => expect(isHeld(name, { gone: [known] }, says)).toBe(held));
});

it.each([
  ['Harrowgate Foods', 'user:me | has | a call with harrowgate on Thursday'],
  ['Harrowgate Foods', 'ines | email | ines@harrowgate.com'],
  ['Theo Marsh', 'user:me | met | Marsh on Monday'],
  ['Theo Marsh', 'marsh | likes | tea'],
  ['The Harrow Group', 'user:me | met | Harrow on Monday'],
])('limits 18 and 36, missed though it says the name: %s, "%s"', (name, says) => expect(isHeld(name, {}, says)).toBe(false));

describe('characters that nobody sees, or sees as a space', () => {
  const TAG = '\u{E0061}';
  /** Each reads as the plain one: to a person, or where the character is left out. */
  const THEO = ['The\u200bo', 'T\u034fheo', `Theo${TAG}`, '\u202eTheo', 'The\u00ado', 'Theo\u3164', '\uffa0Theo', 'Th\u3164eo', 'Theo\u2800', 'Th\u2800eo'];
  const TWO_WORDS = ['\u00a0', '\u2003', '\u3000', '\u2028', '\t', ' \u200b ', '\u3164', '\uffa0', '\u2800', ` ${TAG}`].map((gap) => `Harrowgate${gap}Foods`);

  it.each(THEO)('one word: %j', (written) => {
    const small = written.toLowerCase();
    for (const says of [`user:me | met | ${written} in Leeds`, `${small} | lives_in | Leeds`, `user:me | told_${small}_about | the move`]) {
      expect(isHeld('Theo', {}, says)).toBe(true);
    }
    for (const says of ['user:me | met | Theo in Leeds', 'theo | lives_in | Leeds']) expect(isHeld(written, {}, says)).toBe(true);
  });

  it.each(TWO_WORDS)('two words: %j', (written) => {
    expect(called(written)).toEqual(called('Harrowgate Foods'));
    for (const says of [`user:me | invoices | ${written} monthly`, `${written.toLowerCase()} | pays | monthly`]) {
      expect(isHeld('Harrowgate Foods', {}, says)).toBe(true);
      expect(isHeld(written, {}, says)).toBe(true);
    }
    // The short form, with the same character behind it.
    const [, gap] = /^Harrowgate(.+)Foods$/su.exec(written)!;
    expect(isHeld('Harrowgate Foods', {}, `user:me | met | Harrowgate${gap}on Thursday`)).toBe(true);
  });

  it('nor do they hide another heading, a label, or a word that is written small', () => {
    expect(called('Harrowgate Foods', { headings: ['Harrow\u200bgate\u3164renewal'] })).toEqual(['harrowgate food']);
    expect(called('Harrow deal', { gone: ['har\u3164row | plan | a takeover'] })).toEqual(['harrow deal', 'harrow (capital)']);
    expect(called('Leeds Bank', { gone: ['bank_of\u2800lee\u034fds | opens | in May'] })).toEqual(called('Leeds Bank', { gone: ['bank_of_leeds | opens | in May'] }));
    expect(called('Cello', { gone: ['user:me | plays | cel\u034flo\u3164in the evenings'] })).toEqual(['cello']);
    expect(called('Landlord', { gone: ['us\u200ber_land\u3164lord | raises | the rent in March'] })).toEqual(['landlord']);
    expect(called('Theo', { gone: ['user_theo | role | support lead'], stays: ['user:me | works_with | Noor and\u3164The\u200bo'] })).toEqual(['theo (capital)']);
  });

  it('nor make a name of two others, or of a part of one', () => {
    expect(isHeld('Theo', {}, 'user:me | met | Theodor\u200ba in Leeds')).toBe(false);
    expect(isHeld('Theo', {}, 'user:me | met | The\u3164Orbells in Leeds')).toBe(false);
    expect(isHeld('राम', {}, 'user:me | visited | रो\u200dम')).toBe(false);
  });
});

describe('whoever speaks is nobody\'s name, and neither is the agent', () => {
  it.each(['user', 'user:me', 'User', 'the_user', 'The User', 'us\u200ber', 'user\u3164', 'user\ufe0f:me', '_user:me', 'user_:me', 'User:me'])('the person: %j', (about) => {
    expect(called('User research', { gone: [`${about} | leads | the interviews`] })).toEqual(['user research']);
    expect(isHeld('User Research', { gone: [`${about} | leads | the interviews`] }, `${about} | lives_in | Leeds`)).toBe(false);
  });

  it.each(['assistant', 'the_assistant', 'The Assistant', 'assis\u200btant', 'assistant\u3164', '_assistant', 'the_assis\u{E0061}tant'])('the agent: %j', (about) => {
    expect(called('The Assistant Manager', { gone: [`${about} | told | them`] })).toEqual(called('The Assistant Manager'));
    expect(isHeld('Assistant Manager', {}, `${about} | recommended | an early start`)).toBe(false);
  });

  // Somebody of theirs, and things that only begin like it.
  it.each(['user_research', 'users', 'the_users', 'assistant_manager'])('but this is: %j', (about) => {
    const name = about.replace('the_', '').replace('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    expect(isHeld(name, {}, `${about} | starts | in May`)).toBe(true);
  });
});

describe('the people that a heading is', () => {
  const [THEO, PRIYA] = ['user:u-1', 'user:u-2'];
  const labels = new Map([[THEO, 'Theo Marsh'], [PRIYA, 'Priya Nair']]);
  const people = (name: string, gone: string[], headings: string[] = [], called = labels) =>
    peopleOf({ name, gone: gone.map(memory), stays: [], headings }, called);

  it('whoever of its memories has its name, once', () => {
    expect(people('Theo Marsh', [`${THEO} | prefers | short emails`, `${THEO} | role | runs the warehouse`, `${PRIYA} | works_with | Theo Marsh`, 'theo_marsh | plays | chess'])).toEqual([THEO]);
    expect(people('Theo Marsh', [`${PRIYA} | works_with | Theo Marsh`])).toEqual([]);
    expect(people('Warehouse', [`${THEO} | role | runs the warehouse`])).toEqual([]);
  });

  it('not when another heading is called so too, as for any label', () => {
    const his = [`${THEO} | prefers | short emails`];
    expect(people('Theo Marsh onboarding', his, ['Orbell', 'Theo Marsh'])).toEqual([]);
    expect(people('Theo Marsh', his, ['Orbell', 'Theo Marsh onboarding'])).toEqual([THEO]);
  });

  it('nobody whose name is not known, whatever the heading says', () => {
    const unknown = new Map([[THEO, 'a teammate']]);
    for (const name of ['Teammate', 'A teammate', 'Teammate of the month', 'Theo Marsh']) expect(people(name, [`${THEO} | prefers | short emails`], [], unknown)).toEqual([]);
    expect(people('Theo Marsh', [`${THEO} | prefers | short emails`], [], new Map())).toEqual([]);
  });

  it('nor whoever speaks, nor the agent', () => {
    for (const [name, about] of [['User', 'user'], ['The user', 'the_user'], ['You', 'you'], ['Assistant', 'assistant']]) expect(people(name!, [`${about} | likes | tea`])).toEqual([]);
  });
});
