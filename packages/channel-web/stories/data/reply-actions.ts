import type { AgentDetail, ThreadMessage } from '@/lib/workspace-api';
import type { MemoryUsedStatement } from '@/lib/workspace-types';
import type { Answers } from '../lib/answers';
import { ago, DAY } from '../lib/clock';
import { ASKED, chatOf, REPLY, streaming } from './skills-used';

type Reply = Extract<ThreadMessage, { kind: 'agent' }>;

let ids = 0;
const memory = (about: string, relation: string, value: string, over: Partial<MemoryUsedStatement> = {}): MemoryUsedStatement => ({
  id: `memory-${++ids}`,
  about,
  relation,
  value,
  when: ago(6 * DAY),
  savedBy: 'agent',
  ...over,
});

export const one = [memory('Harbor Dental', 'wants_updates', 'on Fridays, before noon', { savedBy: 'person' })];
export const some = [
  ...one,
  memory('Harbor Dental', 'main_contact', 'Theo Okafor'),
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

const asked: ThreadMessage = { kind: 'user', id: 'turn-1', text: ASKED };

/** A finished reply, with these memories. */
export const replied = (memories: MemoryUsedStatement[] = [], over: Partial<Reply> = {}, chat: Partial<AgentDetail> = {}): Answers => ({
  ...chatOf({
    thread: [
      asked,
      { kind: 'agent', id: 'turn-2', text: REPLY, at: ago(5), ...(memories.length > 0 ? { memoryUsed: { statements: memories, visibility: 'personal' } } : {}), ...over },
    ],
    ...chat,
  }),
  'POST /api/workspace/agents/:agentId/memory/correct': { id: 'memory-fixed' },
  'POST /api/workspace/agents/:agentId/memory/uncorrect': { undone: true },
});

/** The connection went before the reply was done. */
export const brokeOff: Answers = {
  ...chatOf({ liveReqId: 'reply' }),
  'GET /api/chat/stream/:reqId': () =>
    streaming([
      { reqId: 'reply', seq: 1, kind: 'text', text: 'The update is ready to send: the new booking page, two fixes, and' },
      { reqId: 'reply', error: 'sandbox-terminated' },
    ]),
};
