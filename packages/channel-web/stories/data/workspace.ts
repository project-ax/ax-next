import type { DecisionsPage } from '@/lib/workspace-api';
import type { Decision, WorkspaceAgent } from '@/lib/workspace-types';
import type { Answers } from '../lib/answers';
import { ago, DAY } from '../lib/clock';
import { agents, FERN, JUNIPER } from './base';

export const decision: Decision = {
  id: 'decision-email',
  agentId: JUNIPER,
  conversationId: 'chat-launch',
  kind: 'action',
  attendance: 'unattended',
  status: 'pending',
  irreversible: true,
  freshness: null,
  approvalScopes: ['once'],
  summary: 'Send the launch email to 214 customers',
  detail: 'The draft is ready and the list has been checked for duplicates.',
  preview: {
    meta: 'To: Customers who asked for updates',
    body: 'Hello,\n\nThe new scheduling page is live today. You can try it from your account now.\n\nThe Example team',
  },
  request: { tool: 'send_email', input: '{"list":"launch-updates"}', truncated: false },
  task: null,
  checkIn: null,
  primaryLabel: 'Send it',
  secondaryLabel: 'Not now',
  ghostLabel: 'Open the chat',
  approvedText: 'Sent.',
  dismissedText: 'Not sent.',
  createdAt: ago(18),
  expiresAt: ago(-2 * DAY),
  resolvedAt: null,
  staleReason: null,
  pendingUntil: null,
  undoable: false,
};

const working: WorkspaceAgent = {
  ...agents[1]!,
  state: 'working',
  now: 'Matching invoices to payments',
  counter: { done: 31, total: 48, unit: 'invoices' },
  startedAt: ago(9),
};

/** Two things waiting on you, and an agent mid-task. */
export const busyToday: Answers = {
  'GET /api/workspace/state': { agents: agents.map((a) => (a.id === FERN ? working : a)) },
  'GET /api/workspace/decisions': {
    decisions: [
      decision,
      {
        ...decision,
        id: 'decision-refund',
        agentId: FERN,
        conversationId: 'chat-invoices',
        irreversible: false,
        summary: 'Mark invoice 1042 as paid',
        detail: 'The payment arrived with a different reference, so I want you to check it first.',
        preview: null,
        primaryLabel: 'Mark as paid',
        createdAt: ago(55),
      },
    ],
  } satisfies DecisionsPage,
};
