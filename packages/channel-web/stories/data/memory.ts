/**
 * What the Memory pages show: Sam's agent Juniper, the team's agent Fern, and Sage, which Noor shares with Sam.
 * The companies, the people and what is said about them are invented.
 */
import type { FactMemoryPage, MemoryPages, PageMemory } from '@/lib/workspace-api';
import { status, type Answers } from '../lib/answers';
import { ago, DAY } from '../lib/clock';
import { FERN, JUNIPER, SAGE } from './base';

type Topic = MemoryPages['topics'][number];
type Thing = Topic['things'][number];
type Sentence = Thing['sentences'][number];

let ids = 0;
/** One stored memory, noted `days` ago. */
const memory = (aboutText: string, relation: string, value: string, days: number, over: Partial<PageMemory> = {}): PageMemory => ({
  id: `memory-${++ids}`,
  aboutText,
  relation,
  value,
  when: ago(days * DAY),
  savedBy: 'agent',
  ...over,
});

/** A sentence, and the memories it was written from. */
const says = (text: string, ...memories: PageMemory[]): Sentence => ({ text, memories });

const thing = (name: string, sentences: Sentence[], over: Partial<Pick<Thing, 'more' | 'over'>> = {}): Thing => ({
  id: `thing-${++ids}`,
  name,
  over: false,
  more: [],
  sentences,
  ...over,
});

const topic = (id: string, name: string, things: Thing[], told: PageMemory[] = []): Topic => ({ id, name, things, told });

const countOf = (topics: Topic[]): number =>
  topics.reduce((all, { things, told }) => all + told.length + things.reduce((sum, { sentences, more }) => sum + more.length + sentences.flatMap(({ memories }) => memories).length, 0), 0);

const pagesOf = (topics: Topic[], over: Partial<MemoryPages> = {}): MemoryPages => ({
  shared: false,
  canChange: true,
  sorting: 'idle',
  total: countOf(topics),
  unsorted: 0,
  topics,
  emptyTopics: [],
  forgotten: [],
  ...over,
});

const noTopics = (over: Partial<MemoryPages>): MemoryPages => pagesOf([], over);

// ── Juniper: Sam's own ───────────────────────────────────────────────────────

const LONG_NAME = 'Highfell, Low Fields and the six other clinics that buy through one shared framework';

/** The line that the dialog and the Forget are shown on. */
export const FELLSIDE_LINE = 'Fellside’s messages backed up for six hours on December 10, after the upgrade.';

const fellside = thing(
  'Fellside',
  [
    says(
      FELLSIDE_LINE,
      memory('Fellside', 'incident', 'messages backed up for six hours on December 10', 5),
      memory('Fellside', 'incident_cause', 'it started after the upgrade to version 4.2', 4),
    ),
    says('Noor is their main contact, and wants to hear before anyone else does.', memory('Fellside', 'main_contact', 'Noor, who wants to hear first', 12)),
    says('Their contract comes up for renewal at the end of March.', memory('Fellside', 'renewal', 'end of March', 33)),
  ],
  {
    more: [
      memory('Fellside', 'prefers', 'a phone call over an email when something breaks', 41),
      memory('Fellside', 'sites', 'four clinics and one mobile unit', 48),
    ],
  },
);

const framework = thing(
  LONG_NAME,
  [
    says(
      'They asked for one contract at one price instead of eight separate site licences, and want an answer before the end of January so their board can vote on it at its first meeting of the year.',
      memory(LONG_NAME, 'asked_for', 'one contract at one price instead of eight site licences', 8),
      memory(LONG_NAME, 'deadline', 'an answer before the end of January', 8),
      memory(LONG_NAME, 'board', 'votes at its first meeting of the year', 7),
    ),
    says(
      'You want the price held only if the first four sites move over by March.',
      memory('you', 'decided', 'the price holds only if four sites move by March', 6, { savedBy: 'person' }),
      memory(LONG_NAME, 'first_sites', 'four, moving by March', 6),
    ),
  ],
  { more: [memory(LONG_NAME, 'contact', 'Theo speaks to their operations lead', 19)] },
);

const harbor = thing('Harbor Dental', [
  says('Harbor Dental wants updates on Fridays, before noon.', memory('Harbor Dental', 'wants_updates', 'on Fridays, before noon', 9, { savedBy: 'person' })),
  says('Theo Okafor signs off their booking page.', memory('Harbor Dental', 'approver', 'Theo Okafor, for the booking page', 15)),
]);

const eastmoor = thing(
  'Eastmoor',
  [says('Their room tables were changed by hand over a weekend, with no ticket.', memory('Eastmoor', 'incident', 'room tables changed by hand, with no ticket', 26))],
  { over: true },
);

const topics: Topic[] = [
  topic('goals', 'Strategy and goals', [
    thing('Three-year plan', [
      says('New custom work stops on January 1: customers use the standard connection or pay double for services.', memory('Three-year plan', 'decided', 'no new custom connections from January 1', 14)),
      says('Tarnhow asked for the focused version of the deck.', memory('Three-year plan', 'audience', 'Tarnhow wants the focused version', 22)),
    ]),
    thing('Support targets', [says('No more than eight missed response times this quarter.', memory('Support targets', 'limit', 'eight missed response times this quarter', 30))]),
  ]),
  topic('projects', 'Projects', [
    thing('Booking page', [says('The new booking page goes live on December 18.', memory('Booking page', 'launch_date', 'December 18', 3))]),
    thing('Porto offsite', [says('Travel is on hold until Ines signs off the budget.', memory('Porto offsite', 'status', 'travel on hold until Ines signs it off', 12))]),
    thing('Desk access', [says('Visitors’ badges should work two days before they arrive.', memory('Desk access', 'proposal', 'badges work two days before a visit', 27))]),
  ]),
  topic(
    'customers',
    'Customers and partners',
    [framework, fellside, harbor, eastmoor],
    [
      memory('assistant', 'told_user', 'you told me Fellside prefers a call, so I drafted notes for one rather than an email', 4),
      memory('assistant', 'told_user', 'the framework’s board meets in the second week of January, going by the minutes you shared', 7),
    ],
  ),
  topic('operations', 'Operations', [
    thing('Emergency spend', [says('One-off spend up to £2,000 can go ahead, with Noor signing afterwards.', memory('Emergency spend', 'rule', 'up to £2,000 first, Noor signs afterwards', 18))]),
    thing('Desk bookings', [says('A desk is released if nobody has badged in by 8:45.', memory('Desk bookings', 'rule', 'released at 8:45 without a badge swipe', 36))]),
  ]),
  topic('people', 'People', [
    thing('Theo Lindqvist', [says('Theo would rather fix things than write them down, so ask him for a short ticket first.', memory('Theo Lindqvist', 'habit', 'fixes first, writes it down later', 11))]),
    thing('Neil', [says('Neil runs the Tuesday review in person, at the whiteboard.', memory('Neil', 'habit', 'runs the Tuesday review at the whiteboard', 24))]),
  ]),
  topic('you', 'About you', [
    thing('How you like to work', [
      says('You like short emails with the ask in the first line.', memory('you', 'prefers', 'short emails with the ask in the first line', 6, { savedBy: 'person' })),
      says('You meet in the quiet corner upstairs when you can.', memory('you', 'prefers', 'the quiet corner upstairs for meetings', 29)),
      says('You need forty minutes to cross town from the train.', memory('you', 'travel', 'forty minutes from the train to a meeting', 44)),
    ], { more: [memory('you', 'prefers', 'calls after ten, not before', 52)] }),
    thing('Leo’s 40th', [
      says('You’re planning a weekend away in March for your brother Leo’s 40th.', memory('you', 'planning', 'a March weekend away for Leo’s 40th', 10)),
      says('You’d pick the coast, somewhere with an open fire and a pub you can walk to.', memory('you', 'prefers', 'the coast, an open fire and a pub within walking distance', 10)),
    ]),
  ]),
];

const forgotten: MemoryPages['forgotten'] = [
  { at: ago(1 * DAY), ids: ['memory-gone-1'], thing: 'Tarnhow board pack' },
  { at: ago(3 * DAY), ids: ['memory-gone-2'], text: 'The triage deck goes out on Thursday mornings.' },
  { at: ago(9 * DAY), ids: ['memory-gone-3'], memory: memory('Harbor Dental', 'invoice_day', 'the 28th of each month', 40) },
  { at: ago(17 * DAY), ids: ['memory-gone-4'] },
];

/** What the search answers with, whatever is typed. */
const found: FactMemoryPage = {
  statements: [
    ...fellside.sentences.flatMap(({ memories }) => memories),
    ...fellside.more,
    memory('Fellside', 'drafted', 'a holding reply about the backed-up messages', 4),
  ].map((one) => ({ ...one, about: one.aboutText })),
  degraded: [],
  visibility: 'personal',
};

const answersFor = (agent: string, pages: MemoryPages): Answers => ({
  [`GET /api/workspace/agents/${agent}/memory/pages`]: pages satisfies MemoryPages,
});

export const juniper: Answers = {
  ...answersFor(JUNIPER, pagesOf(topics, { emptyTopics: [{ id: 'market', name: 'Market' }, { id: 'products', name: 'Products' }], forgotten })),
  [`POST /api/workspace/agents/${JUNIPER}/memory/recall`]: found satisfies FactMemoryPage,
  [`POST /api/workspace/agents/${JUNIPER}/memory/forget`]: { forgotten: true },
  [`POST /api/workspace/agents/${JUNIPER}/memory/forget-thing`]: { ids: ['memory-gone-5'] },
};

// ── An agent that others use too ─────────────────────────────────────────────

const teamTopics = (): Topic[] => [
  topic('customers', 'Customers and partners', [
    thing('St Orrin’s', [
      says('St Orrin’s want to leave the new version because of trouble signing in on tablets.', memory('St Orrin’s', 'complaint', 'tablet sign-in trouble on the new version', 3)),
      says('Theo suggests switching on the PIN sign-in before anyone rolls back.', memory('St Orrin’s', 'proposal', 'switch on PIN sign-in first', 2)),
    ]),
    thing('Fellside', [
      says('A clean-up on their side reset shift settings, and Theo ran a test restore.', memory('Fellside', 'incident', 'shift settings reset by a clean-up', 12)),
      says('Travel time between visits was fixed by correcting staff postcodes.', memory('Fellside', 'fix', 'staff postcodes corrected', 55)),
    ]),
    thing('Larkwater', [says('Keep messages to Larkwater to three sentences.', memory('Larkwater', 'prefers', 'messages of three sentences at most', 20))]),
  ]),
  topic('products', 'Products', [
    thing('Orbit', [
      says('The office remote desktop blocks a hard refresh, so use the reload arrow.', memory('Orbit', 'workaround', 'use the reload arrow', 16)),
      says('Noor asked for a short reply that first-line support can use for timeouts.', memory('Orbit', 'request', 'a short support reply for timeouts', 40)),
    ]),
  ]),
  topic('people', 'People', [
    thing('Marta', [says('Marta signs replies as Marta Ruiz.', memory('Marta', 'signs_as', 'Marta Ruiz', 8))]),
    thing('Callum', [
      says('Callum prefers quieter places near Whitehall Road.', memory('Callum', 'prefers', 'quieter places near Whitehall Road', 23)),
      says('Callum works in support.', memory('Callum', 'team', 'support', 60)),
    ]),
  ]),
];

/** Fern is the team's, and Sam may change what it remembers. */
export const fern = answersFor(FERN, pagesOf(teamTopics(), { shared: true, total: countOf(teamTopics()) + 3, unsorted: 3 }));
/** Sage is Noor's: Sam can read it, and no more. */
export const sage = answersFor(SAGE, pagesOf(teamTopics(), { shared: true, canChange: false }));

// ── Before there are pages ───────────────────────────────────────────────────

const few: Topic[] = [
  topic('you', 'About you', [
    thing('Your work', [
      says('You run operations for a team of forty.', memory('you', 'role', 'runs operations for forty people', 2)),
      says('The triage deck goes out on Thursday mornings.', memory('Triage deck', 'goes_out', 'Thursday mornings', 2)),
      says('Spending over £1,500 needs Ines to approve it.', memory('Spending', 'approval', 'Ines, over £1,500', 1)),
      says('You like short emails with the ask in the first line.', memory('you', 'prefers', 'short emails with the ask first', 1, { savedBy: 'person' })),
    ], { more: [memory('you', 'prefers', 'calls after ten', 1)] }),
  ], [memory('assistant', 'told_user', 'the triage deck was last sent on December 10', 1)]),
];

export const onlyAFew = answersFor(JUNIPER, pagesOf(few));
export const nothingYet = answersFor(JUNIPER, noTopics({}));
export const sorting = answersFor(JUNIPER, noTopics({ sorting: 'working', total: 212, unsorted: 212 }));
export const cannotSort = answersFor(JUNIPER, noTopics({ sorting: 'stopped', total: 212, unsorted: 212 }));
export const couldNotLoad: Answers = { [`GET /api/workspace/agents/${JUNIPER}/memory/pages`]: status(500) };
