import type { AgentDetail, ThreadMessage } from '@/lib/workspace-api';
import type { MemoryChanged, MemoryUsedStatement } from '@/lib/workspace-types';
import type { Answers } from '../lib/answers';
import { ago, DAY } from '../lib/clock';
import { JUNIPER } from './base';
import { ASKED, chatOf, REPLY, streaming } from './skills-used';

type Reply = Extract<ThreadMessage, { kind: 'agent' }>;

let ids = 0;
const memory = (about: string, relation: string, value: string, over: Partial<MemoryUsedStatement> = {}): MemoryUsedStatement => ({
  id: `memory-${++ids}`,
  about,
  aboutText: about,
  relation,
  value,
  when: ago(6 * DAY),
  savedBy: 'agent',
  ...over,
});

export const one = [memory('Harbor Dental', 'wants_updates', 'on Fridays, before noon', { savedBy: 'person' })];
const contact = memory('Harbor Dental', 'main_contact', 'Theo Okafor');
export const some = [
  ...one,
  contact,
  memory('Harbor Dental', 'invoice_day', 'the 28th of each month', { closedSince: 'replaced' }),
  memory('Booking page', 'launch_date', 'December 11', { closedSince: 'forgotten' }),
];
/** A long list, with what nobody would write on purpose near its top. */
export const many = [
  ...one,
  memory('Harbor Dental', 'asked_for', 'an update that says what shipped, what broke, what we did about it and what is next, in that order, with no more than two sentences for each, and with the numbers from the support inbox at the end so that they can be pasted into the report for the board'),
  memory('נועם', 'prefers', 'סיכום קצר בעברית, בלי קבצים מצורפים'),
  memory('Site', 'staging_address', 'https://staging-booking-page-for-harbor-dental-and-partners.example.com/preview?version=2026-12-11'),
  memory('Footer', 'says', '<b>Harbor Dental</b> [open](https://example.com)'),
  ...Array.from({ length: 35 }, (_, i) => memory(`Ticket ${401 + i}`, 'waits_for', i === 9 ? 'Theo’s answer' : 'the next release')),
];

/** A finished reply, with these memories. */
export const replied = (memories: MemoryUsedStatement[] = [], over: Partial<Reply> = {}, chat: Partial<AgentDetail> = {}, ask = ASKED): Answers => ({
  ...chatOf({
    thread: [
      { kind: 'user', id: 'turn-1', text: ask },
      { kind: 'agent', id: 'turn-2', text: REPLY, at: ago(5), ...(memories.length > 0 ? { memoryUsed: { statements: memories, visibility: 'personal' } } : {}), ...over },
    ],
    ...chat,
  }),
  'POST /api/workspace/agents/:agentId/memory/correct': ({ body }) => {
    const { ids, value } = body as { ids: string[]; value: string };
    return { saved: [{ id: 'memory-fixed', value, replaced: ids }] };
  },
  'POST /api/workspace/agents/:agentId/memory/uncorrect': { undone: true },
  'POST /api/workspace/agents/:agentId/memory/forget': { forgotten: true },
  'POST /api/workspace/agents/:agentId/memory/unforget': ({ body }) => ({ restored: (body as { ids: string[] }).ids }),
});

const invoiceDay = memory('Harbor Dental', 'invoice_day', 'the 28th of each month');
export const forgot: MemoryChanged = { id: 'change-forgot', kind: 'forgot', before: [contact, invoiceDay] };
export const fixed: MemoryChanged = { id: 'change-fixed', kind: 'fixed', before: [contact], after: memory('Harbor Dental', 'main_contact', 'Noor Haddad') };
export const saved: MemoryChanged = { id: 'change-saved', kind: 'saved', before: [], after: memory('Booking page', 'launch_date', 'December 11') };
export const savedLong: MemoryChanged = {
  id: 'change-saved-long',
  kind: 'saved',
  before: [],
  after: memory('Site', 'staging_address', `${'the preview of the booking page, for Harbor Dental and for nobody else until it is out, '.repeat(3)}at https://staging-booking-page-for-harbor-dental-and-partners.example.com/preview?version=2026-12-11`),
};

/** A reply to somebody who asked for these changes. The chat says what came of an Undo when it is read after it. */
export const changed = (
  memoryChanged: MemoryChanged[],
  [ask, text]: readonly [ask: string, text: string],
  used: MemoryUsedStatement[] = [],
  came: Pick<MemoryChanged, 'undone' | 'final'> = { undone: true },
): Answers => {
  let now = memoryChanged;
  const undo = (kind: MemoryChanged['kind'], answer: object) => () => {
    now = now.map((change) => (change.kind === kind ? { ...change, ...came } : change));
    return answer;
  };
  const read = `GET /api/workspace/agents/${JUNIPER}`;
  const chat = () => replied(used, { text, memoryChanged: now }, {}, ask);
  return {
    ...chat(),
    [read]: () => chat()[read],
    'POST /api/workspace/agents/:agentId/memory/unforget': undo('forgot', { restored: [contact.id, invoiceDay.id] }),
    'POST /api/workspace/agents/:agentId/memory/uncorrect': undo('fixed', { undone: came.undone === true }),
    'POST /api/workspace/agents/:agentId/memory/forget': undo('saved', { forgotten: true }),
  };
};

/** The connection went before the reply was done. */
export const brokeOff: Answers = {
  ...chatOf({ liveReqId: 'reply' }),
  'GET /api/chat/stream/:reqId': () =>
    streaming([
      { reqId: 'reply', seq: 1, kind: 'text', text: 'The update is ready to send: the new booking page, two fixes, and' },
      { reqId: 'reply', error: 'sandbox-terminated' },
    ]),
};
