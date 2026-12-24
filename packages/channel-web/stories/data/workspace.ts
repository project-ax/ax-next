import type { BoardState, DecisionsPage, GrantsPage } from '@/lib/workspace-api';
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
  summary: 'Wants to send the launch email to 214 customers',
  detail: 'It stopped before doing this, because that would send the launch email to 214 customers. Nothing has happened yet — it is waiting for your answer.',
  preview: {
    meta: 'To: Customers who asked for updates',
    body: 'Hello,\n\nThe new scheduling page is live today. You can try it from your account now.\n\nThe Example team',
  },
  request: { tool: 'send_email', input: '{"list":"launch-updates"}', truncated: false },
  task: null,
  checkIn: null,
  primaryLabel: 'Yes, go ahead',
  secondaryLabel: 'Show me the details',
  ghostLabel: "No — I'll handle it",
  approvedText: 'You said yes, so it may send the launch email to 214 customers.',
  dismissedText: 'You turned this down. It did not send the launch email to 214 customers, and nothing ran.',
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
  'GET /api/workspace/state': { agents: agents.map((a) => (a.id === FERN ? working : a)) } satisfies BoardState,
  'GET /api/workspace/decisions': {
    decisions: [
      decision,
      {
        ...decision,
        id: 'decision-refund',
        agentId: FERN,
        conversationId: 'chat-invoices',
        irreversible: false,
        summary: 'Wants to mark invoice 1042 as paid',
        detail: 'It stopped before doing this, because that would mark invoice 1042 as paid. Nothing has happened yet — it is waiting for your answer.',
        preview: null,
        createdAt: ago(55),
      },
    ],
  } satisfies DecisionsPage,
};

const wants = (agentId: string, connectorId: string, name: string, needs: 'nothing' | 'sign-in' | 'key'): GrantsPage['grants'][number] => ({
  agentId,
  conversationId: `chat-${connectorId}`,
  request: { kind: 'connector', connectorId, name, needs },
});

/** Juniper asks for a connector that takes nothing but a yes. */
export const connectorAsked: Answers = {
  'GET /api/workspace/grants': { grants: [wants(JUNIPER, 'help-desk', 'Help desk', 'nothing')] } satisfies GrantsPage,
};

/** One card for each thing adding a connector can take. */
export const connectorsAsked: Answers = {
  'GET /api/workspace/grants': {
    grants: [
      wants(JUNIPER, 'help-desk', 'Help desk', 'nothing'),
      wants(FERN, 'calendar', 'Team calendar', 'sign-in'),
      wants(JUNIPER, 'shipping', 'Parcel tracking', 'key'),
    ],
  } satisfies GrantsPage,
};
