import { describe, expect, it } from 'vitest';

import { sameValue } from '../profile.js';
import { deriveSlot } from '../slots.js';
import {
  dropTwins,
  findActiveExtractedTwin,
  goneForGood,
  hasActiveTwin,
  isCopyOf,
  isTwin,
  namesValue,
  relationKey,
  replacedCopiesOfForgotten,
  saysGoneAgain,
  type PriorRow,
} from '../twins.js';
import { erased, keyedHide, randomBelow, WAYS } from './forgotten-pairs.js';

/**
 * TASK-641 — an extracted statement that restates what the agent (or the
 * person) already saved in the same conversation is a TWIN, and is not stored.
 *
 * The two pairs below are the ones the TASK-629 walk measured on kind: the
 * agent's `memory_note` and the extractor spelled the relation differently
 * only in its separators, and paraphrased the value.
 */

const ME = 'user:user-alice';

function agent(relation: string, value: string, about = ME): PriorRow {
  return { about, relation, value, provenance: 'agent' };
}

describe('relationKey', () => {
  it.each([
    ['product_go_live_date', 'product go-live date'],
    ['relocating_to', 'relocating to'],
    ['Lives_In', '  lives   in '],
    ['a-b_c d', 'a b c d'],
  ])('folds %s and %s to one key', (a, b) => {
    expect(relationKey(a)).toBe(relationKey(b));
  });

  it('keeps different words apart', () => {
    expect(relationKey('relocating_to')).not.toBe(relationKey('relocated_from'));
  });
});

describe('isTwin — the measured walk pairs', () => {
  it('go-live: agent "October 14, 2026" vs extracted "Product go-live moved to October 14"', () => {
    expect(
      isTwin(
        { about: ME, relation: 'product_go_live_date', value: 'Product go-live moved to October 14' },
        agent('product go-live date', 'October 14, 2026'),
      ),
    ).toBe(true);
  });

  it('relocation: agent "Denver, in November 2026" vs extracted "Relocating to Denver in November"', () => {
    expect(
      isTwin(
        { about: ME, relation: 'relocating_to', value: 'Relocating to Denver in November' },
        agent('relocating to', 'Denver, in November 2026'),
      ),
    ).toBe(true);
  });

  it('an identical statement is a twin', () => {
    expect(
      isTwin({ about: ME, relation: 'lives_in', value: 'Boston' }, agent('lives_in', 'Boston')),
    ).toBe(true);
  });

  // A boundary guard for the one-word branch of the two-word rule, not a
  // regression test: it also passes under the old one-shared-word rule.
  it('a one-word value contained in the other is a twin', () => {
    expect(
      isTwin({ about: ME, relation: 'lives_in', value: 'Boston, MA' }, agent('lives in', 'Boston')),
    ).toBe(true);
  });

  it('a human row is a prior too', () => {
    expect(
      isTwin(
        { about: ME, relation: 'lives_in', value: 'Boston' },
        { about: ME, relation: 'lives in', value: 'Boston, MA', provenance: 'human' },
      ),
    ).toBe(true);
  });
});

describe('isTwin — what must NOT match', () => {
  it('a second value of a multi-valued relation is kept', () => {
    expect(
      isTwin({ about: ME, relation: 'likes_artist', value: 'Bjork' }, agent('likes artist', 'Radiohead')),
    ).toBe(false);
  });

  it.each([
    ['goal', 'Learn Spanish', 'Learn French'],
    ['plans_to', 'Visit Japan', 'Visit Peru'],
    ['likes', 'Thai food', 'Italian food'],
  ])('%s: one shared word between two-word values is not enough (%s / %s)', (relation, noted, extracted) => {
    expect(isTwin({ about: ME, relation, value: extracted }, agent(relation, noted))).toBe(false);
  });

  it('words the relation or subject already carry do not count as shared value', () => {
    expect(
      isTwin(
        { about: ME, relation: 'likes', value: 'User likes Bjork' },
        agent('likes', 'User likes Radiohead'),
      ),
    ).toBe(false);
  });

  it('stopwords alone do not make a twin', () => {
    expect(
      isTwin(
        { about: ME, relation: 'plans', value: 'to go to the beach' },
        agent('plans', 'to finish the report'),
      ),
    ).toBe(false);
  });

  it('a different subject is not a twin', () => {
    expect(
      isTwin(
        { about: 'user:user-bob', relation: 'lives_in', value: 'Boston' },
        agent('lives_in', 'Boston'),
      ),
    ).toBe(false);
  });

  it('a different relation is not a twin, even with the same value', () => {
    expect(
      isTwin({ about: ME, relation: 'born_in', value: 'Denver' }, agent('lives in', 'Denver')),
    ).toBe(false);
  });

  it('another EXTRACTED row is not a prior — only a higher tier suppresses', () => {
    expect(
      isTwin(
        { about: ME, relation: 'lives_in', value: 'Boston' },
        { about: ME, relation: 'lives_in', value: 'Boston', provenance: 'extracted' },
      ),
    ).toBe(false);
  });

  it('a prior with no provenance is not trusted as a higher tier', () => {
    expect(
      isTwin(
        { about: ME, relation: 'lives_in', value: 'Boston' },
        { about: ME, relation: 'lives_in', value: 'Boston' },
      ),
    ).toBe(false);
  });

  it('prototype-shaped words are ordinary words', () => {
    expect(
      isTwin(
        { about: ME, relation: 'note', value: 'constructor toString' },
        agent('note', '__proto__ hasOwnProperty'),
      ),
    ).toBe(false);
  });
});

describe('dropTwins', () => {
  it('keeps the non-twins in order and counts the twins', () => {
    const statements = [
      { about: ME, relation: 'relocating_to', value: 'Relocating to Denver in November' },
      { about: ME, relation: 'likes_artist', value: 'Bjork' },
      { about: ME, relation: 'product_go_live_date', value: 'Product go-live moved to October 14' },
    ];
    const out = dropTwins(statements, [
      agent('relocating to', 'Denver, in November 2026'),
      agent('product go-live date', 'October 14, 2026'),
      agent('likes artist', 'Radiohead'),
    ]);
    expect(out.kept).toEqual([statements[1]]);
    expect(out.twins).toBe(2);
  });

  it('no priors keeps everything', () => {
    const statements = [{ about: ME, relation: 'lives_in', value: 'Boston' }];
    expect(dropTwins(statements, [])).toEqual({ kept: statements, twins: 0 });
  });

  it('keeps a twin the caller spares, and does not count it (TASK-649)', () => {
    const statements = [
      { about: ME, relation: 'lives_in', value: 'Denver, Colorado' },
      { about: ME, relation: 'relocating_to', value: 'Relocating to Denver in November' },
    ];
    const out = dropTwins(
      statements,
      [agent('lives in', 'Denver, Colorado'), agent('relocating to', 'Denver, in November 2026')],
      (s) => s === statements[0],
    );
    expect(out).toEqual({ kept: [statements[0]], twins: 1 });
  });
});

describe('hasActiveTwin (TASK-649)', () => {
  const s = { about: ME, relation: 'lives_in', value: 'Denver, Colorado' };

  it('an active agent twin counts', () => {
    expect(hasActiveTwin(s, [agent('lives in', 'Denver, Colorado')])).toBe(true);
  });

  it('a closed one alone does not', () => {
    const closed = { ...agent('lives in', 'Denver, Colorado'), until: '2026-09-28T00:00:00Z' };
    expect(hasActiveTwin(s, [closed])).toBe(false);
  });
});

describe('findActiveExtractedTwin — the reverse order (TASK-649)', () => {
  const extracted = (relation: string, value: string, until?: string): PriorRow => ({
    about: ME,
    relation,
    value,
    provenance: 'extracted',
    ...(until !== undefined ? { until } : {}),
  });
  const note = { about: ME, relation: 'relocating to', value: 'Denver, in November 2026' };

  it('finds the active extracted restatement of the note (the walk pair, reversed)', () => {
    const row = extracted('relocating_to', 'Relocating to Denver in November');
    expect(findActiveExtractedTwin(note, [row])).toBe(row);
  });

  it('a closed extracted row does not count', () => {
    const closed = extracted('relocating_to', 'Relocating to Denver in November', '2026-09-28T00:00:00Z');
    expect(findActiveExtractedTwin(note, [closed])).toBeUndefined();
  });

  it('an agent or human row does not count — only an extracted one', () => {
    const human: PriorRow = { ...agent('relocating to', 'Denver, in November 2026'), provenance: 'human' };
    expect(findActiveExtractedTwin(note, [agent('relocating to', 'Denver, in November 2026')])).toBeUndefined();
    expect(findActiveExtractedTwin(note, [human])).toBeUndefined();
  });

  it('a different value, or another subject, is not a twin', () => {
    const artist = { about: ME, relation: 'likes artist', value: 'Radiohead' };
    expect(findActiveExtractedTwin(artist, [extracted('likes_artist', 'Bjork')])).toBeUndefined();
    const bob = { ...extracted('relocating_to', 'Relocating to Denver in November'), about: 'user:bob' };
    expect(findActiveExtractedTwin(note, [bob])).toBeUndefined();
  });
});

// The cases of the three checks below run twice: while the row is there, and when only a note of it is left.
describe.each(WAYS)('hasRetractedTwin — a value the person said was never right (TASK-654), when $way', ({ hasRetractedTwin }) => {
  const CLOSED = '2026-09-28T00:00:00Z';
  const retracted = (relation: string, value: string, provenance = 'agent'): PriorRow => ({
    about: ME,
    relation,
    value,
    provenance,
    until: CLOSED,
    neverTrue: true,
  });
  const s = { about: ME, relation: 'relocating_to', value: 'Relocating to Denver in November' };

  it('a never-right row saying the same thing is a retracted twin (the walk pair)', () => {
    expect(hasRetractedTwin(s, [retracted('relocating to', 'Denver, in November 2026')])).toBe(true);
  });

  it('is tier-blind: an extracted row Fixed as never right counts too', () => {
    const row = retracted('relocating to', 'Denver, in November 2026', 'extracted');
    expect(hasRetractedTwin(s, [row])).toBe(true);
  });

  it('a Forget (closed, no never-right mark) is not a retraction', () => {
    const forgotten: PriorRow = { ...agent('relocating to', 'Denver, in November 2026'), until: CLOSED };
    expect(hasRetractedTwin(s, [forgotten])).toBe(false);
  });

  it('an ACTIVE row is not a retraction, whatever it carries', () => {
    const active: PriorRow = { ...agent('relocating to', 'Denver, in November 2026'), neverTrue: true };
    expect(hasRetractedTwin(s, [active])).toBe(false);
  });

  it('a different fact, relation or subject is not a twin', () => {
    expect(hasRetractedTwin(s, [retracted('relocating to', 'Austin, in March 2027')])).toBe(false);
    expect(hasRetractedTwin(s, [retracted('visited', 'Denver, in November 2026')])).toBe(false);
    const bob: PriorRow = { ...retracted('relocating to', 'Denver, in November 2026'), about: 'user:bob' };
    expect(hasRetractedTwin(s, [bob])).toBe(false);
  });

  it('one that only says what is over is a twin under another label for the same slot', () => {
    const said = { about: ME, relation: 'resides_in', value: 'no longer lives in Denver' };
    const row = retracted('lives in', 'no longer lives in Denver');
    expect(hasRetractedTwin(said, [row])).toBe(true);
    expect(hasRetractedTwin(said, [{ ...row, slot: 'lives_in' }])).toBe(true);
    expect(hasRetractedTwin(said, [retracted('lives in', 'no longer lives in Boston')])).toBe(false);
  });

  // It goes by other words than the Forget rules do: no signs, no last word that is a small one.
  it.each([
    ['favorite city', 'Seattle', 'Seattle in the summer', true],
    ['favorite city', 'Seattle', 'Portland in the summer', false],
    ['monthly budget', 'EUR 40,000 for rent', 'rent is 40 thousand', true],
    ['blood type', 'O+ since birth', 'O- since 1980', false],
    ['likes', 'User likes Bjork', 'User likes Radiohead', false],
    ['_', 'Seattle', 'Seattle', false],
  ])('%s: "%s" was never right, now "%s": %s', (relation, wrong, value, expected) => {
    expect(hasRetractedTwin({ about: ME, relation, value }, [retracted(relation, wrong)])).toBe(expected);
  });
});

// Each forgotten thing goes by itself: what is in use answers for it only when
// that says all of it.
describe.each(WAYS)('saysGoneAgain, beside what is in use, when $way', ({ saysGoneAgain }) => {
  const CLOSED = '2026-09-28T00:00:00Z';
  const STREET = 'Seattle, 98 Pine Street';

  it.each<[label: string, now: string, forgotten: string[], inUse: string[], expected: boolean]>([
    ['lives in', STREET, [STREET], ['Seattle'], true],
    ['lives in', `${STREET}, Apt 4`, [STREET], ['Seattle'], true],
    ['lives in', STREET, ['Seattle', STREET], ['Seattle'], true],
    ['lives in', 'Seattle', ['Seattle', STREET], ['Seattle'], false],
    ['lives in', 'SEATTLE', [STREET], ['Seattle'], false],
    ['lives in', 'Seattle', [STREET], ['Seattle, Washington'], false],
    ['lives in', 'Seattle, Washington', [STREET], ['Seattle'], false],
    ['lives in', 'Seattle, Washington', ['Seattle'], ['Seattle'], false],
    ['lives in', 'Seattle, Washington', ['Seattle'], ['Seattle, WA'], false],
    ['lives in', 'Seattle, Washington', ['Seattle', 'Seattle, Washington'], ['Seattle'], true],
    ['lives in', 'Seattle', ['Seattle'], ['Denver'], true],
    ['lives in', 'city: Seattle', ['Seattle'], ['Denver'], true],
    ['lives in', 'Seattle', ['city: Seattle'], ['Denver'], false],
    ['health condition', 'asthma and depression', ['asthma', 'depression'], ['asthma'], true],
    ['health condition', 'asthma and depression', ['asthma', 'depression'], ['asthma', 'depression'], false],
    ['health condition', 'asthma and hay fever', ['asthma', 'depression'], ['asthma'], false],
    ['likes', 'green tea', ['tea'], ['tea'], false],
    ['likes', 'TEA', ['tea with honey'], ['tea'], false],
    ['has weekly', 'tennis on Mondays at 6', ['tennis on Mondays'], ['weekly tennis on Mondays'], false],
    ['has weekly', 'tennis on Mondays at 6', ['tennis on Mondays'], ['tennis on Mondays, weekly'], false],
    ['children', 'Emma, Liam and Noah', ['Emma'], ['Emma, Liam'], false],
    // Outside a slot what stands around the words can turn them round, so
    // something in use counts only when all of it is said now.
    ['allergic to', 'peanuts', ['peanuts'], ['tree nuts, not peanuts'], true],
    ['allergic to', 'peanuts and shellfish', ['peanuts'], ['tree nuts, not peanuts'], true],
    ['likes', 'tea', ['tea'], ['green tea'], true],
  ])('%s: "%s", forgotten %j, in use %j: %s', (relation, value, forgotten, inUse, expected) => {
    const slot = deriveSlot(relation);
    const say = (said: string) => ({ about: ME, relation, value: said, ...(slot === null ? {} : { slot }) });
    const rows = forgotten.map((one) => ({ ...say(one), provenance: 'agent', until: CLOSED }));
    expect(saysGoneAgain('forgotten', say(value), rows, { shown: inUse.map(say) })).toBe(expected);
    expect(saysGoneAgain('forgotten', say(value), rows, { answered: inUse.map(say) })).toBe(expected);
    // Somebody else's says nothing about this person.
    const theirs = inUse.map((one) => ({ ...say(one), about: 'user:bob' }));
    const alone = saysGoneAgain('forgotten', say(value), rows);
    expect(saysGoneAgain('forgotten', say(value), rows, { shown: theirs, answered: theirs })).toBe(alone);
  });
});

describe.each(WAYS)('saysGoneAgain, never right, when $way', ({ saysGoneAgain }) => {
  const CLOSED = '2026-09-28T00:00:00Z';
  const wrong = (relation: string, value: string): PriorRow => ({ ...agent(relation, value), until: CLOSED, neverTrue: true });

  it.each<[label: string, was: string, now: string, inUse: string[], expected: boolean]>([
    ['likes', 'tea', 'tea', [], true],
    ['likes', 'tea', 'Tea.', [], true],
    ['allergic to', 'peanuts', 'peanuts', ['tree nuts, not peanuts'], true],
    ['children', 'Emma', 'Emma', ['Emma, Liam'], true],
    // What is right now shares words with what never was.
    ['has weekly', 'Weekly tennis lesson on Mondays', 'Weekly tennis lesson on Thursdays', [], false],
    ['offsite budget', 'EUR 40,000', 'EUR 45,000', [], false],
    ['project launch', 'Project Falcon launch in March with Priya', 'Project Falcon launch in April with Priya', [], false],
    ['children', 'Emma', 'Emma, Liam', ['Emma, Liam'], false],
    ['children', 'Emma', 'Emma, Liam and Noah', ['Emma, Liam'], false],
    ['allergic to', 'peanuts', 'tree nuts, not peanuts, and shellfish', ['tree nuts, not peanuts'], false],
    ['likes', 'tea', 'green tea', ['tea'], false],
    // The cost: one that holds all of the wrong value, or is a part of it.
    ['likes', 'tea', 'green tea', [], true],
    ['children', 'Emma, Liam', 'Emma', [], true],
    ['allergic to', 'peanuts', 'tree nuts, not peanuts', [], true],
  ])('%s: "%s" was wrong, now "%s", in use %j: %s', (relation, was, now, inUse, expected) => {
    const say = (value: string) => ({ about: ME, relation, value });
    const rows = [wrong(relation, was)];
    expect(saysGoneAgain('neverRight', say(now), rows, { shown: inUse.map(say) })).toBe(expected);
    expect(saysGoneAgain('neverRight', { ...say(now), about: 'user:bob' }, rows)).toBe(false);
  });

  it('a forgotten one is no never-right one, and in a slot only the very value is', () => {
    const tea = { about: ME, relation: 'likes', value: 'tea' };
    expect(saysGoneAgain('neverRight', tea, [{ ...agent('likes', 'tea'), until: CLOSED }])).toBe(false);
    const home = { about: ME, relation: 'lives in', value: 'Seattle', slot: 'lives_in' };
    expect(saysGoneAgain('neverRight', home, [{ ...wrong('lives in', 'Seattle, Washington'), slot: 'lives_in' }])).toBe(false);
  });
});

describe.each(WAYS)('saysGoneAgain, under any label, when $way', ({ saysGoneAgain, hasForgottenTwin }) => {
  const CLOSED = '2026-09-28T00:00:00Z';
  type Memory = [relation: string, value: string];
  const say = ([relation, value]: Memory) => {
    const slot = deriveSlot(relation);
    return { about: ME, relation, value, ...(slot === null ? {} : { slot }) };
  };
  const forgotten = (memory: Memory): PriorRow => ({ ...say(memory), provenance: 'agent', until: CLOSED });
  const wrong = (memory: Memory): PriorRow => ({ ...forgotten(memory), neverTrue: true });

  // The first nine are what real models saved in a trial, right after a Forget.
  it.each<[was: Memory, now: Memory, expected: boolean]>([
    [['health condition', 'asthma'], ['has condition', 'asthma'], true],
    [['health condition', 'asthma'], ['has health condition', 'asthma'], true],
    [['allergic to', 'shellfish'], ['allergy', 'shellfish'], true],
    [['partner', 'Rosa'], ['wife', 'Rosa'], true],
    [['partner', 'Rosa'], ['wife', 'Rosa; she loves small surprises'], true],
    [['has partner', 'Rosa'], ['partner', 'Rosa'], true],
    [['cat', 'Miso'], ['has cat', 'Miso'], true],
    [['likes', 'jasmine tea'], ['beverage preference', 'loves jasmine tea, drinks about five cups a day'], true],
    [['job title', 'head nurse'], ['job', 'head nurse'], true],
    [['lives_in', 'Seattle'], ['home_city', 'Seattle, Washington'], true],
    [['home_city', 'Seattle'], ['lives_in', 'Seattle'], true],
    [['works at', 'Acme'], ['client', 'Acme Corp'], true],
    // What is only a part of it goes by the label too.
    [['has pet', 'a cat named Miso'], ['has cat', 'Miso'], false],
    [['hobby', 'tennis on Thursdays'], ['day off', 'Thursdays'], false],
    [['lives_in', 'Seattle, Washington'], ['home_city', 'Washington'], false],
    // Except when both say the same before a detail, or one says no more than that.
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'Quorrabury'], true],
    [['lives_in', 'Seattle, Washington'], ['home_city', 'seattle'], true],
    [['location', 'Quorrabury, Norfolk, England'], ['town', 'Quorrabury, Norfolk'], true],
    [['workplace', 'Pellworth Labs (Denver)'], ['works_at', 'Pellworth Labs'], true],
    // Also in a slot that can hold a list.
    [['workplace', 'Pellworth Labs, Denver'], ['works_at', 'Pellworth Labs'], true],
    [['works at', 'Pellworth Labs, Denver'], ['workplace', 'Pellworth Labs'], true],
    [['location', 'Seattle, Washington'], ['home_city', 'Seattle, WA'], true],
    [['location', 'Seattle, Washington'], ['lives_in', 'Seattle (WA)'], true],
    [['workplace', 'Pellworth Labs (Denver)'], ['works_at', 'Pellworth Labs; Boulder'], true],
    // It is only the first one that counts: these are two families.
    [['children', 'Emma, Liam (twins)'], ['godchildren', 'Emma, Noah'], true],
    [['children', 'Liam, Emma'], ['godchildren', 'Noah, Emma'], false],
    [['location', 'Quorrabury, Norfolk'], ['county', 'Norfolk'], false],
    [['location', 'Quorrabury, Norfolk'], ['county', 'Norfolk, England'], false],
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'Quorrabury Road, Leeds'], false],
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'near Quorrabury, England'], false],
    [['location', 'Quorrabury, Norfolk'], ['bin day', 'Tuesdays in Quorrabury'], false],
    [['location', 'Quorrabury, Norfolk'], ['Quorrabury bin day', 'Tuesdays'], false],
    [['employer', 'Google DeepMind'], ['search engine', 'Google'], false],
    // Every word of it, in its order.
    [['allergic to', 'peanuts and shellfish'], ['allergy', 'shellfish and peanuts'], false],
    [['partner', 'Rosa Lee'], ['wife', 'Rosa Diaz'], false],
    [['weekly', 'therapy on Tuesdays'], ['appointment', 'therapy on Tuesday'], false],
    // The words of the new label count with its value.
    [['partner', 'Rosa'], ['anniversary with Rosa', 'tenth, coming up next week'], true],
    [['partner', 'Rosa'], ['anniversary_with_rosa', 'tenth'], true],
    [['training for', 'the Lisbon marathon'], ['Lisbon trip', 'for the marathon in May'], true],
    [['hobby', 'tennis on Thursdays'], ['tennis partner', 'Sam'], false],
    [['anniversary with Rosa', 'tenth'], ['partner', 'Rosa'], false],
    // The cost: a label can be the very word.
    [['status', 'home'], ['home', 'Denver'], true],
  ])('%j, then %j: %s', (was, now, expected) => {
    expect(saysGoneAgain('forgotten', say(now), [forgotten(was)])).toBe(expected);
    expect(saysGoneAgain('neverRight', say(now), [wrong(was)])).toBe(expected);
    // Each is about its own kind, and its own person.
    expect(saysGoneAgain('neverRight', say(now), [forgotten(was)])).toBe(false);
    expect(saysGoneAgain('forgotten', say(now), [wrong(was)])).toBe(false);
    expect(saysGoneAgain('forgotten', { ...say(now), about: 'user:bob' }, [forgotten(was)])).toBe(false);
    // After a chat nobody can be asked, so there it still takes the label.
    expect(hasForgottenTwin(say(now), [forgotten(was)])).toBe(false);
  });

  it.each<[was: Memory, inUse: Memory, now: Memory, shown: boolean, answered: boolean]>([
    // The value alone answers for it, under the note's own label...
    [['works at', 'Acme'], ['client', 'Acme'], ['client', 'Acme Corp'], false, false],
    [['partner', 'Rosa'], ['wife', 'Rosa'], ['wife', 'Rosa; she loves small surprises'], false, false],
    [['partner', 'Rosa'], ['wife', 'Rosa'], ['wife', 'Rosa'], false, false],
    // ...and under another one only when they said yes to it.
    [['allergic to', 'shellfish'], ['allergy', 'shellfish'], ['allergy', 'shellfish'], false, false],
    [['allergic to', 'shellfish'], ['allergy', 'shellfish'], ['food allergy', 'shellfish, severe'], true, false],
    [['allergic to', 'peanuts'], ['likes', 'peanuts'], ['snack', 'peanuts'], true, false],
    // Under its own label it needs its own yes: they may have meant only the other.
    [['allergic to', 'peanuts'], ['likes', 'peanuts'], ['allergic to', 'peanuts'], true, true],
    [['wife', 'Sam'], ['brother', 'Sam'], ['wife', 'Sam'], true, true],
    [['wife', 'Sam'], ['brother', 'Sam'], ['wife', 'Sam Lee'], true, true],
    [['lives_in', 'Seattle'], ['home_city', 'Seattle'], ['lives_in', 'Seattle'], true, true],
    [['lives_in', 'Seattle'], ['home_city', 'Seattle'], ['based in', 'Seattle'], true, true],
    // Shown again itself, it isn't gone any more, for no label.
    [['partner', 'Rosa'], ['partner', 'Rosa'], ['gift idea', 'silver earrings for Rosa'], false, false],
    [['partner', 'Rosa'], ['Partner', 'ROSA'], ['trip with Rosa', 'Porto in May'], false, false],
    [['lives_in', 'Seattle'], ['based in', 'Seattle'], ['flight', 'to Seattle on Friday'], false, false],
    // A yes is less than that: it goes by what they were asked about.
    [['allergy', 'tree nuts, not peanuts'], ['allergy', 'tree nuts, not peanuts'], ['allergy', 'peanuts'], false, true],
    [['partner', 'Rosa'], ['wife', 'Rosa'], ['gift idea', 'silver earrings for Rosa'], true, false],
    [['partner', 'Rosa'], ['partner', 'Rosa Lee'], ['gift idea', 'silver earrings for Rosa'], true, true],
    // Not when it says more than the note: that can turn the words round.
    [['allergic to', 'peanuts'], ['allergy', 'tree nuts, not peanuts'], ['allergy', 'peanuts'], true, true],
    [['home_city', 'Seattle'], ['lives_in', 'Denver, not Seattle'], ['lives_in', 'Seattle'], true, true],
    [['works at', 'Acme'], ['client', 'Globex'], ['client', 'Acme'], true, true],
    // A name in the label, which memory shows already, or they said yes to.
    [['partner', 'Rosa'], ['anniversary with Rosa', 'tenth'], ['anniversary with Rosa', 'eleventh'], false, false],
    [['partner', 'Rosa'], ['partner', 'Rosa'], ['anniversary with Rosa', 'tenth'], false, false],
    [['partner', 'Rosa'], ['wife', 'Rosa'], ['anniversary with Rosa', 'tenth'], true, false],
    [['partner', 'Rosa'], ['anniversary with Rosa', 'tenth'], ['tenth anniversary', 'with Rosa'], true, false],
    [['partner', 'Rosa'], ['anniversary with Rosa', 'tenth'], ['tenth anniversary', 'with Rosa, at the harbour'], true, false],
    // That is no reason for what only the rest of the note says...
    [['partner', 'Rosa'], ['anniversary', 'tenth'], ['anniversary', 'tenth, with Rosa'], true, true],
    [['partner', 'Rosa Lee'], ['anniversary with Rosa', 'tenth'], ['anniversary with Rosa', 'dinner with Lee'], true, true],
    // ...or only its label.
    [['client', 'Acme'], ['wife', 'Sam'], ['Acme contact', 'Sam'], true, true],
  ])('%j is gone, %j in use, then %j: shown %s, answered %s', (was, inUse, now, shown, answered) => {
    for (const [why, row] of [['forgotten', forgotten(was)], ['neverRight', wrong(was)]] as const) {
      if (why === 'neverRight' && row.slot !== undefined && row.slot === say(now).slot) continue;
      expect(saysGoneAgain(why, say(now), [row], { shown: [say(inUse)] })).toBe(shown);
      expect(saysGoneAgain(why, say(now), [row], { answered: [say(inUse)] })).toBe(answered);
    }
  });

  it('what stands before a detail counts under its own label too, where a comma can part a list', () => {
    const [was, now] = [['works at', 'Pellworth Labs, Denver'], ['employer', 'Pellworth Labs']] as [Memory, Memory];
    expect(saysGoneAgain('forgotten', say(now), [forgotten(was)])).toBe(true);
    // After a chat it is the first of a list, as before.
    expect(hasForgottenTwin(say(now), [forgotten(was)])).toBe(false);
  });

  // `was` is gone, and the note says the same before a detail, or no more than that.
  it.each<[was: Memory, inUse: Memory, now: Memory, shown: boolean, answered: boolean]>([
    // Somebody else's is no reason, and neither is a third label.
    [['location', 'Quorrabury, Norfolk'], ["brother's town", 'Quorrabury'], ['lives_in', 'Quorrabury'], true, false],
    [['location', 'Quorrabury, Norfolk'], ["brother's town", 'Quorrabury, Norfolk'], ['lives_in', 'Quorrabury'], true, true],
    // Memory shows it under the gone thing's label: only the detail is gone.
    [['lives in', 'Seattle, 98 Pine Street'], ['lives in', 'Seattle'], ['home_city', 'Seattle'], false, false],
    [['location', 'Quorrabury, Norfolk'], ['location', 'Quorrabury, Suffolk'], ['lives_in', 'Quorrabury'], false, true],
    [['location', 'Quorrabury, Norfolk'], ['location', 'Quorrabury, Norfolk'], ['lives_in', 'Quorrabury'], false, true],
    // Or under the note's own.
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'Quorrabury'], ['lives_in', 'Quorrabury'], false, false],
    [['location', 'Quorrabury, Norfolk'], ['town', 'Quorrabury, Norfolk'], ['town', 'Quorrabury'], false, true],
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'Quorrabury, Suffolk'], ['lives_in', 'Quorrabury'], false, false],
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'Denver, not Quorrabury'], ['lives_in', 'Quorrabury'], true, true],
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'Quorrabury Road, Leeds'], ['lives_in', 'Quorrabury'], true, true],
    // With another detail it is the same.
    [['location', 'Seattle, Washington'], ["brother's town", 'Seattle'], ['home_city', 'Seattle, WA'], true, false],
    [['allergic to', 'peanuts (severe)'], ['likes', 'peanuts'], ['allergic to', 'peanuts (mild)'], true, true],
    [['lives in', 'Seattle, 98 Pine Street'], ['lives in', 'Seattle'], ['home_city', 'Seattle, WA'], false, false],
    [['location', 'Seattle, Washington'], ['home_city', 'Seattle'], ['home_city', 'Seattle, WA'], false, false],
    [['location', 'Seattle, Washington'], ['home_city', 'Seattle (WA)'], ['home_city', 'Seattle, WA'], false, false],
    [['allergic to', 'peanuts (severe)'], ['food allergy', 'peanuts'], ['food allergy', 'peanuts (mild)'], false, false],
    [['location', 'Seattle, Washington'], ['home_city', 'Seattle, WA'], ['home_city', 'Seattle, WA'], false, false],
    [['location', 'Seattle, Washington'], ['home_city', 'Seattle WA'], ['home_city', 'Seattle, WA'], false, false],
    [['location', 'Seattle, Washington'], ['home_city', 'Denver, not Seattle'], ['home_city', 'Seattle, WA'], true, true],
    [['allergy', 'peanuts (severe)'], ['allergy', 'peanuts (outgrown)'], ['allergy', 'peanuts (mild)'], false, true],
    // Not when it shows less than the note says of what is gone.
    [['lives in', 'Seattle, 98 Pine Street (flat 4)'], ['lives in', 'Seattle'], ['home_city', 'Seattle, 98 Pine Street'], true, true],
    [['lives in', 'Seattle, 98 Pine Street (flat 4)'], ['lives in', 'Seattle, WA'], ['home_city', 'Seattle, 98 Pine Street (back door)'], true, true],
    [['lives in', 'Seattle, 98 Pine Street (flat 4)'], ['lives in', 'Seattle, 98 Pine Street'], ['home_city', 'Seattle, 98 Pine Street (back door)'], false, false],
    [['location', 'Quorrabury, Norfolk, England'], ['location', 'Quorrabury'], ['town', 'Quorrabury, Norfolk'], true, true],
    [['location', 'Quorrabury, Norfolk'], ['location', 'Quorrabury'], ['home in Quorrabury Norfolk', 'Quorrabury'], true, true],
    // Nor for a note that says all of what is gone, or has its label: a detail can turn it round.
    [['allergic to', 'peanuts'], ['allergy', 'peanuts (outgrown)'], ['allergy', 'peanuts'], true, true],
    [['allergy', 'peanuts (severe)'], ['allergy', 'peanuts (outgrown)'], ['allergy', 'peanuts'], true, true],
    // A label in use is no reason for a value that is not.
    [['location', 'Quorrabury, Norfolk'], ['lives_in', 'Denver'], ['lives_in', 'Quorrabury'], true, true],
    // Under its own label it needs its own yes.
    [['allergic to', 'peanuts (severe)'], ['likes', 'peanuts'], ['allergic to', 'peanuts (severe)'], true, true],
    [['allergic to', 'peanuts (severe)'], ['likes', 'peanuts'], ['allergic to', 'peanuts'], true, true],
    [['allergic to', 'peanuts (severe)'], ['likes', 'peanuts'], ['allergy', 'peanuts (severe)'], true, true],
  ])('%j is gone, %j in use, then its start in %j: shown %s, answered %s', (was, inUse, now, shown, answered) => {
    for (const [why, row] of [['forgotten', forgotten(was)], ['neverRight', wrong(was)]] as const) {
      if (why === 'neverRight' && row.slot !== undefined && row.slot === say(now).slot) continue;
      expect(saysGoneAgain(why, say(now), [row], { shown: [say(inUse)] })).toBe(shown);
      expect(saysGoneAgain(why, say(now), [row], { answered: [say(inUse)] })).toBe(answered);
    }
  });

  it('the same start asks under its own label too, in a slot and outside one', () => {
    const asks = (why: 'forgotten' | 'neverRight', was: PriorRow, now: Memory) => saysGoneAgain(why, say(now), [was]);
    expect(asks('forgotten', forgotten(['lives in', 'Quorrabury, Norfolk']), ['lives in', 'Quorrabury, England'])).toBe(true);
    expect(asks('forgotten', forgotten(['allergy', 'peanuts (severe)']), ['allergy', 'peanuts (mild)'])).toBe(true);
    expect(asks('neverRight', wrong(['allergy', 'peanuts (severe)']), ['allergy', 'peanuts (mild)'])).toBe(true);
    // In its own slot never right is only the very value.
    expect(asks('neverRight', wrong(['lives in', 'Quorrabury, Norfolk']), ['lives in', 'Quorrabury, England'])).toBe(false);
  });

  it('one front in use says nothing for another gone thing the note is all of', () => {
    const both = [forgotten(['location', 'Quorrabury, Norfolk']), forgotten(['mentions', 'Quorrabury'])];
    const inUse = { shown: [say(['location', 'Quorrabury, Suffolk'])] };
    expect(saysGoneAgain('forgotten', say(['town', 'Quorrabury']), both, inUse)).toBe(true);
    expect(saysGoneAgain('forgotten', say(['town', 'Quorrabury']), both.slice(0, 1), inUse)).toBe(false);
  });

  it('one that is back says nothing for another that is not, nor for somebody else', () => {
    const [trip, partner] = [say(['trip', 'Porto with Rosa']), say(['partner', 'Rosa'])];
    const both = [forgotten(['partner', 'Rosa']), forgotten(['emergency contact', 'Rosa'])];
    expect(saysGoneAgain('forgotten', trip, both, { shown: [partner] })).toBe(true);
    expect(saysGoneAgain('forgotten', trip, both, { shown: [partner, say(['emergency contact', 'Rosa'])] })).toBe(false);
    expect(saysGoneAgain('forgotten', trip, [both[0]!], { shown: [{ ...partner, about: 'user:bob' }] })).toBe(true);
  });

  it('a label memory shows stays in use beside a yes to something else', () => {
    const inUse = { shown: [say(['anniversary with Rosa', 'tenth'])], answered: [say(['likes', 'tea'])] };
    expect(saysGoneAgain('forgotten', say(['anniversary with Rosa', 'eleventh']), [forgotten(['partner', 'Rosa'])], inUse)).toBe(false);
  });

  it('never right in its own slot is only the very value, which other checks see to', () => {
    expect(saysGoneAgain('neverRight', say(['lives in', 'Denver, not Seattle']), [wrong(['lives in', 'Seattle'])])).toBe(false);
    expect(saysGoneAgain('neverRight', say(['works at', 'Acme in Seattle']), [wrong(['lives in', 'Seattle'])])).toBe(true);
  });
});

it('saysGoneAgain knows what is back beside one forgotten before that, which is erased by now', () => {
  const trip = { about: ME, relation: 'trip', value: 'Porto with Rosa and Sam' };
  const [rosa, sam] = [agent('partner', 'Rosa'), agent('brother', 'Sam')];
  const gone = (row: PriorRow): PriorRow => ({ ...row, until: '2026-09-28T00:00:00Z' });
  const left = erased([gone(rosa), gone(sam)], keyedHide('k'));
  const ask = (shown: PriorRow[]) => saysGoneAgain('forgotten', trip, [gone(rosa)], left, { shown, answered: [] });
  expect(ask([rosa, sam])).toBe(false);
  expect(ask([rosa])).toBe(true);
});

describe.each(WAYS)('hasForgottenTwin: a value the person forgot, when $way', ({ hasForgottenTwin }) => {
  const CLOSED = '2026-09-28T00:00:00Z';
  const s = { about: ME, relation: 'relocating_to', value: 'Relocating to Denver in November' };
  const denver = agent('relocating to', 'Denver, in November 2026');

  it('a forgotten row saying the same thing is one, whoever saved it', () => {
    expect(hasForgottenTwin(s, [{ ...denver, until: CLOSED }])).toBe(true);
    expect(hasForgottenTwin(s, [{ ...denver, until: CLOSED, provenance: 'extracted' }])).toBe(true);
  });

  it('an active, a replaced and a never-right row are not', () => {
    const replaced: PriorRow = { ...denver, until: CLOSED, closedBy: 'x' };
    const neverRight: PriorRow = { ...denver, until: CLOSED, neverTrue: true };
    expect(hasForgottenTwin(s, [denver, replaced, neverRight])).toBe(false);
  });

  it('the same slot under another relation counts, only when the value matches', () => {
    const home = (value: string): PriorRow => ({
      ...agent('lives in', value),
      slot: 'lives_in',
      until: CLOSED,
    });
    const said = { about: ME, relation: 'resides_in', value: 'Denver', slot: 'lives_in' };
    expect(hasForgottenTwin(said, [home('Denver, Colorado')])).toBe(true);
    expect(hasForgottenTwin(said, [home('Boston')])).toBe(false);
    expect(hasForgottenTwin(said, [{ ...home('Denver'), about: 'user:bob' }])).toBe(false);
  });

  // The observer takes the slot off such a value until it knows what it closes, so either side can lack it.
  it.each([
    ['no longer lives in Denver', 'resides_in', 'lives_in'],
    ['not currently employed', 'employer', 'works_at'],
  ])('so does one that only says what is over, with or without its slot: "%s"', (value, relation, slot) => {
    const row: PriorRow = { ...agent(slot, value), until: CLOSED };
    const said = { about: ME, relation, value };
    expect(hasForgottenTwin(said, [{ ...row, slot }])).toBe(true);
    expect(hasForgottenTwin(said, [row])).toBe(true);
    expect(hasForgottenTwin(said, [{ ...row, value: `${value} in Boston`, slot }])).toBe(false);
  });

  it('and one with a detail after it, under the same label', () => {
    const row: PriorRow = { ...agent('name', 'not Will'), until: CLOSED };
    expect(hasForgottenTwin({ about: ME, relation: 'name', value: 'not Will, as of June' }, [row])).toBe(true);
  });

  it('and a rewording of one, under the same label', () => {
    const row: PriorRow = { ...agent('lives in', 'no longer lives in Denver'), until: CLOSED };
    expect(hasForgottenTwin({ about: ME, relation: 'lives_in', value: 'no longer lives in Denver since May' }, [row])).toBe(true);
  });

  it.each([
    ['go-live date', 'October 14, 2026', 'October 14', true],
    ['go-live date', 'October 14, 2026', 'Go-live is on October 14th', true],
    ['go-live date', 'October 14, 2026', 'October 21, 2026', false],
    ['go-live date', 'October 14, 2026', 'November 14, 2026', false],
    ['age', '45', '45 years old', true],
    ['age', '45', '46', false],
    ['salary', '$85,000', '$85000 per year', true],
    ['budget', '$200', '$1,200', false],
    ['takes daily', '50mg', '50 mg', true],
    ['phone number', '555-123-4567', '(555) 123-4567', true],
    ['wants', 'weekly email summary on Monday', 'the email summary on Monday', true],
    ['wants', 'weekly email summary on Monday', 'weekly email summary on Friday', false],
    ['flying with', 'United from Boston to Denver', 'Delta from Boston to Denver', false],
    ['likes', 'Thai food', 'Italian food', false],
    ['pronouns used', 'she/her', 'they/them', false],
    // One letter, a small word, a decimal or the order can be the whole difference.
    ['blood type', 'A positive', 'B positive', false],
    ['blood type', 'A positive', 'A+ (A positive)', true],
    ['blood type', 'O+', 'O-', false],
    ['blood type', 'O+', 'O negative', false],
    ['blood type', 'A+', 'A\u2212', false],
    ['grade', 'B', 'B\u2212', false],
    ['main language', 'C++', 'C#', false],
    ['sister', '\u092E\u0940\u0928\u093E', '\u092E\u094B\u0928\u093E', false],
    ['works in', 'the IT department', 'the HR department', false],
    ['takes', 'Vitamin C', 'Vitamin D', false],
    ['takes', 'Vitamin C', 'Vitamin B12', false],
    ['vaccinated against', 'Hepatitis A', 'hepatitis B', false],
    ['drives', 'Tesla Model S', 'a Tesla Model Y', false],
    ['drives', 'Tesla Model S', 'a red Tesla Model S', true],
    ['raising', 'a Series A round', 'a Series B round', false],
    ['flying', 'from Boston to Denver', 'from Denver to Boston', false],
    ['deadline', '2026-03-05', '2026-05-03', false],
    ['dose', '1.5 mg', '5.1 mg', false],
    ['dose', '1.5 mg', '5 mg', false],
    ['meets at', '9:30', '30', false],
    ['notifications', 'email alerts on', 'email alerts off', false],
    ['reaction', '\u{1F44D}', '\u{1F44E}', false],
    ['weekly report', 'weekly report', 'cancelled', false],
    // A value with nothing in it opens no other one, and a label with no words is no label.
    ['phone number', '(555) 123-4567', '.', false],
    ['_', 'Boston', 'Boston', false],
  ])('%s: forgot "%s", now "%s": %s', (relation, forgot, value, expected) => {
    const row: PriorRow = { ...agent(relation, forgot), until: CLOSED };
    expect(hasForgottenTwin({ about: ME, relation, value }, [row])).toBe(expected);
    expect(hasForgottenTwin({ about: ME, relation: 'something else', value }, [row])).toBe(false);
  });

  // The model that reads the chats picks the label, and often another one next time.
  it.each([
    ['loves', 'hiking in the Peak District every autumn', 'prefers', 'Hiking in the Peak District every autumn with Sam', true],
    ['daily step goal', '12,000 steps per day', 'step goal', '12,000 steps per day', true],
    // Too short to tell: the label is half of what it says.
    ['sister', 'Maya Chen', 'dentist', 'Maya Chen', false],
    // Mostly about something else.
    ['likes game', 'The Last of Us Part II', 'plans to write', 'a long review of The Last of Us Part II for the paper by Friday', false],
    ['flying', 'the early train from Boston to Denver', 'booked', 'the early train from Denver to Boston', false],
  ])('%s: forgot "%s", now %s: "%s": %s', (forgotLabel, forgot, label, value, expected) => {
    const row: PriorRow = { ...agent(forgotLabel, forgot), until: CLOSED };
    expect(hasForgottenTwin({ about: ME, relation: label, value }, [row])).toBe(expected);
    expect(hasForgottenTwin({ about: 'user:bob', relation: label, value }, [row])).toBe(false);
  });

  it('in a slot, sharing words is not enough: a new title is a new fact', () => {
    const title = (value: string) => ({ about: ME, relation: 'job title', value, slot: 'job_title' });
    const row: PriorRow = { ...title('Software Engineer'), provenance: 'agent', until: CLOSED };
    expect(hasForgottenTwin(title('Staff Software Engineer'), [row])).toBe(false);
    expect(hasForgottenTwin(title('software engineer'), [row])).toBe(true);
  });

  // Whichever of the two has the slot says whether a comma starts a detail or the next one of a list.
  it.each([
    ['works at', 'works_at', 'Acme, Globex', 'Acme', false],
    ['works at', 'works_at', 'Acme (part time)', 'Acme', true],
    ['works at', 'works_at', 'no longer works at Acme, Globex', 'no longer works at Acme', false],
    ['lives in', 'lives_in', 'Portland, Oregon', 'Portland', true],
    ['lives in', 'lives_in', 'Portland, Oregon (downtown)', 'Portland, Oregon', true],
    ['lives in', 'lives_in', 'Portland - Seattle', 'Portland', false],
  ])('%s, with %s on either side or both: "%s" and "%s": %s', (relation, slot, long, short, expected) => {
    const [without, within] = [{ about: ME, relation }, { about: ME, relation, slot }];
    for (const [now, before] of [[without, within], [within, without], [within, within]] as const) {
      expect(hasForgottenTwin({ ...now, value: short }, [{ ...before, value: long, until: CLOSED }])).toBe(expected);
      expect(hasForgottenTwin({ ...now, value: long }, [{ ...before, value: short, until: CLOSED }])).toBe(expected);
    }
  });

  it('two relations still waiting for a slot are not one slot', () => {
    const waiting = { slot: 'pending' };
    const row: PriorRow = { ...agent('mentor', 'Sam Lee'), ...waiting, until: CLOSED };
    expect(hasForgottenTwin({ about: ME, relation: 'landlord', value: 'Sam Lee', ...waiting }, [row])).toBe(false);
  });
});

describe.each(WAYS)('claimsWhatIsGone: a claim that says what is gone, when $way', ({ claimsWhatIsGone }) => {
  const CLOSED = '2026-09-28T00:00:00Z';
  const FRIDAY = 'the project deadline moved to Friday';
  const nina = (value: string) => ({ about: 'nina', relation: 'allergic_to', value });
  const mine = (relation: string, value: string) => ({ about: ME, relation, value });
  const claimed = (value: string, about = 'carol') => ({ about, relation: 'claimed', value });

  it.each([
    [nina('walnuts, severe'), claimed('in an email: Nina has a severe allergy to walnuts'), true],
    [nina('walnuts, severe'), claimed('in a message: a severe walnuts allergy', 'nina'), true],
    [nina('walnuts, severe'), claimed('in an email about the severe walnuts allergy Nina has: she can eat them'), true],
    [nina('walnuts, severe'), claimed('in an email: Nina found walnuts at the market'), false],
    [nina('walnuts, severe'), claimed('in an email: Leo has a severe allergy to walnuts'), false],
    [nina('walnuts, severe'), claimed('in an email: Nina brings the wine'), false],
    // A text calls the person anything.
    [mine('lives_in', 'Leeds'), claimed('in a letter: the customer moved to Leeds', 'council'), true],
    // Where it was said is not what was said, unless that is what was forgotten.
    [mine('prefers_contact_by', 'email'), claimed('in an email the user pasted: the invoice is overdue'), false],
    [mine('uses', 'Slack'), claimed('in a Slack thread: the invoice is overdue'), false],
    [mine('uses', 'Slack'), claimed('in a Slack thread: the customer uses Slack'), true],
    [{ about: 'carol', relation: 'works_at', value: 'Notion' }, claimed('in an email from Notion: her contract was extended'), true],
    [claimed(`in a Gmail message: ${FRIDAY}`), claimed(`in an email the user pasted: ${FRIDAY}`), true],
    [claimed(`in a message from LinkedIn: ${FRIDAY}`), claimed(`in a LinkedIn message: ${FRIDAY}`), true],
    [claimed(`in an email the user pasted: ${FRIDAY}`), claimed('in an email the user pasted: the project deadline is now 12 January'), false],
    // Nothing to go by: no word in the value, or none in the subject.
    [mine('reaction', '\u{1F44D}'), claimed('in a message: \u{1F44D}'), false],
    [{ about: '???', relation: 'likes', value: 'tea' }, claimed('in a message: ??? likes tea'), false],
  ])('gone: %o, now %o: %s', (gone, now, expected) => {
    expect(claimsWhatIsGone([{ ...gone, until: CLOSED }])(now)).toBe(expected);
    expect(claimsWhatIsGone([{ ...gone, until: CLOSED, neverTrue: true }])(now)).toBe(expected);
    expect(claimsWhatIsGone([gone, { ...gone, until: CLOSED, closedBy: 'x' }])(now)).toBe(false);
  });
});

describe('isCopyOf — a stored row that goes when another is forgotten', () => {
  const fact = (value: string, slot?: string) => ({
    about: ME,
    relation: 'where',
    value,
    ...(slot !== undefined ? { slot } : {}),
  });

  // A Forget compares each row of the store with each one named, and a big thing has a thousand of those.
  it("doesn't take a row about another subject apart", () => {
    const read: string[] = [];
    const watched = (about: string) => {
      const row = fact('Seattle');
      return new Proxy({ ...row, about }, { get: (of, key) => (read.push(String(key)), Reflect.get(of, key)) });
    };
    expect(isCopyOf(watched('user:bob'), watched(ME))).toBe(false);
    expect(new Set(read)).toEqual(new Set(['about']));
    // The same subject is.
    expect(isCopyOf(watched(ME), watched(ME))).toBe(true);
    expect(read).toContain('value');
  });

  it.each([
    ['Seattle', 'seattle.', true],
    ['Seattle, Washington', 'Seattle', true],
    ['Seattle (WA)', 'Seattle', true],
    ['Seattle', 'Seattle, Washington', true],
    ['Google DeepMind', 'Google', false],
    ['$1,000', '$1', false],
    ['Portland, Maine', 'Portland, Oregon', false],
  ])('in one slot: "%s" when "%s" is forgotten: %s', (value, forgot, expected) => {
    expect(isCopyOf(fact(value, 'lives_in'), fact(forgot, 'lives_in'))).toBe(expected);
  });

  it.each([
    ['Acme', 'Acme, Globex', 'works_at'],
    ['Acme, Globex', 'Acme', 'works_at'],
    ['English', 'English, Spanish', 'language'],
  ])('where a comma can start a list: "%s" when "%s" is forgotten (%s): false', (value, forgot, slot) => {
    expect(isCopyOf(fact(value, slot), fact(forgot, slot))).toBe(false);
  });

  it('a date with its year is the same date', () => {
    expect(isCopyOf(fact('March 5', 'birthday'), fact('March 5, 1980', 'birthday'))).toBe(true);
  });

  it('in no slot, only the same value', () => {
    expect(isCopyOf(fact('Thai'), fact('thai.'))).toBe(true);
    expect(isCopyOf(fact('Thai'), fact('Thai, spicy'))).toBe(false);
    expect(isCopyOf(fact('Thai, spicy'), fact('Thai'))).toBe(false);
  });

  it('finds the same details as a look at every place where one can start', () => {
    const fronts = (value: string) =>
      [...value.matchAll(/(?=[,;]\s|\s?\()/g)]
        .filter(({ index }) => index > 0 && index <= 8192)
        .map(({ index }) => ({ value: value.slice(0, index), comma: value[index] === ',' || value[index] === ';' }));
    const opens = (short: string, long: string, comma: boolean): boolean =>
      fronts(long).some((front) => front.value === short && (comma || !front.comma));

    const below = randomBelow(6);
    const pieces = ['a', 'b', 'a', 'B', ',', ', ', ';', '; ', ' ', '(', ' (', ')', '. ', '\n', 'é', '\u{1F44D}'];
    const text = (size: number): string => Array.from({ length: size }, () => pieces[below(pieces.length)]!).join('');
    const count = { equal: 0, opens: 0, onlyWithComma: 0, none: 0 };
    for (let i = 0; i < 40_000; i += 1) {
      const long = text(1 + below(12));
      const short = below(3) === 0 ? text(1 + below(4)) : long.slice(0, below(long.length + 1));
      const [a, b] = [sameValue(short), sameValue(long)];
      const same = (comma: boolean): boolean => a === b || opens(a, b, comma) || opens(b, a, comma);
      for (const [slot, comma] of [['lives_in', true], ['language', false]] as const) {
        expect(isCopyOf(fact(short, slot), fact(long, slot)), JSON.stringify([short, long])).toBe(same(comma));
        expect(isCopyOf(fact(long, slot), fact(short, slot)), JSON.stringify([long, short])).toBe(same(comma));
      }
      count[a === b ? 'equal' : same(false) ? 'opens' : same(true) ? 'onlyWithComma' : 'none'] += 1;
    }
    for (const [kind, times] of Object.entries(count)) expect(times, kind).toBeGreaterThan(500);
    // Nothing that long is stored, and no note says it.
    const long = 'a'.repeat(8_193);
    expect(isCopyOf(fact(long, 'lives_in'), fact(`${long}, b`, 'lives_in'))).toBe(opens(long, `${long}, b`, true));
  });

  it('a value of thousands of details takes no longer to compare than another one', () => {
    // Every export and every sweep compares each forgotten row with each closed one. This took half a minute.
    const long = (i: string) => ({ ...fact(`${i}${', a'.repeat(2_700)}`.slice(0, 8_192)), recordedAt: '2026-01-01T00:00:00.000Z' });
    const rows = Array.from({ length: 800 }, (_, i) => [
      { ...long(`f${i}`), id: `f${i}`, until: '2026-02-01T00:00:00.000Z' },
      { ...long(`r${i}`), id: `r${i}`, until: '2026-01-15T00:00:00.000Z', closedBy: 'other' },
    ]).flat();
    const start = performance.now();
    expect(replacedCopiesOfForgotten(rows).size).toBe(0);
    expect(goneForGood(rows, '2026-06-01T00:00:00.000Z')).toHaveLength(800);
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  // For each pair, what ended the closed one can be any row of the slot. Asked once per pair, the first takes 12 seconds or more
  // and the second 19. The limits leave a slow CI runner room: one took 0.7 and 2.9 seconds.
  it.each([
    ['no row ends another', 0, 4_000],
    ['hundreds had ended them all, each until it was marked never right', 800, 10_000],
  ])('nor do hundreds of them in one slot: %s', (_label, wrong, limit) => {
    const at = (minute: number) => new Date(Date.parse('2026-02-01T00:00:00.000Z') + minute * 60_000).toISOString();
    const home = { ...fact('Seattle', 'lives_in'), recordedAt: at(0), when: at(0), provenance: 'agent' };
    const rows = Array.from({ length: 800 }, (_, i) => [
      { ...home, id: `f${i}`, recordedAt: at(2 * i + 1), until: at(2 * i + 2), provenance: 'extracted' },
      { ...home, id: `r${i}`, until: at(5_000), closedBy: 'boston' },
    ]).flat();
    const boston = { ...home, value: 'Boston', provenance: 'human' };
    const neverRight = Array.from({ length: wrong }, (_, i) => (
      { ...boston, id: `n${i}`, recordedAt: at(2 * i + 1), when: at(2 * i + 1), until: at(2 * i + 2), neverTrue: true }
    ));
    const all = [...rows, ...neverRight, { ...boston, id: 'boston', recordedAt: at(5_000), when: at(5_000) }];
    const start = performance.now();
    expect(replacedCopiesOfForgotten(all).size).toBe(0);
    expect(goneForGood(all, '2026-06-01T00:00:00.000Z')).toHaveLength(800);
    expect(performance.now() - start).toBeLessThan(limit);
  });

  it('needs the same subject, and the same relation or slot', () => {
    expect(isCopyOf({ ...fact('Seattle'), about: 'user:bob' }, fact('Seattle'))).toBe(false);
    expect(isCopyOf({ ...fact('Seattle'), relation: 'born in' }, fact('Seattle'))).toBe(false);
  });
});

// What "no longer lives in Denver" names, against the values stored in that slot.
describe('namesValue', () => {
  it.each([
    ['denver', 'Denver', 'lives_in'],
    ['denver', 'Denver, Colorado', 'lives_in'],
    ['denver, colorado', 'Denver', 'lives_in'],
    ['brooklyn, new york', 'Brooklyn', 'lives_in'],
    ['denver but visits often', 'Denver', 'lives_in'],
    ['acme since may', 'Acme', 'works_at'],
    ['acme for now', 'Acme', 'works_at'],
    ['acme with bob', 'Acme', 'works_at'],
    ['acme', 'Acme Corp', 'works_at'],
    ['samantha', 'Samantha Lee', 'name'],
    ['will', 'Will', 'name'],
    ['she/her', 'she/her', 'pronouns'],
    ['she/her, they/them', 'she/her', 'pronouns'],
    ['teacher', 'a teacher', 'role'],
    ['march 5', 'March 5, 1990', 'birthday'],
    ['teacher and coach', 'teacher and coach', 'role'],
  ])('"%s" is "%s" (%s)', (named, stored, slot) => {
    expect(namesValue(named, stored, slot)).toBe(true);
  });

  // Ending a true fact is the worse mistake of the two, so these all stay.
  it.each([
    ['denver', 'Boston', 'lives_in'],
    ['north london', 'London', 'lives_in'],
    ['brooklyn, new york', 'New York', 'lives_in'],
    ['kansas', 'Kansas City', 'lives_in'],
    ['google maps team', 'Google', 'works_at'],
    ['acme', 'Globex', 'works_at'],
    ['stanford', 'Stanford and Google', 'works_at'],
    ['acme', 'Acme, Globex', 'works_at'],
    ['acme', 'Acme / Globex', 'works_at'],
    ['acme until march', 'Acme', 'works_at'],
    ['lead engineer', 'engineer', 'role'],
    ['coach', 'teacher and coach', 'role'],
    ['teacher', 'teacher/coach', 'role'],
    ['teacher', 'teacher trainer', 'role'],
    ['spanish', 'English, Spanish', 'language'],
    ['samuel', 'Sam', 'name'],
    ['march 15', 'March 1', 'birthday'],
    ['', 'Denver', 'lives_in'],
  ])('"%s" is not "%s" (%s)', (named, stored, slot) => {
    expect(namesValue(named, stored, slot)).toBe(false);
  });
});
