/**
 * What every signed-in screen asks for: who you are, the brand, and the agents in the sidebar.
 * Everything in `stories/data` is invented. Never paste real data here; emails use example.com.
 */
import type { Branding } from '@/lib/branding';
import type { BootstrapStatus } from '@/lib/bootstrap-status';
import type { AgentDetail, BoardState, DecisionsPage, GrantsPage } from '@/lib/workspace-api';
import type { ChatAgentSummary } from '@/lib/agents';
import type { AgentConnectorsRead, SelfChangesResponse, TasksResponse, WorkspaceAgent } from '@/lib/workspace-types';
import { status, type Answers, type SampleRequest } from '../lib/answers';
import { ago, DAY, HOUR } from '../lib/clock';

export type SampleUser = 'admin' | 'member';

export const PEOPLE = {
  admin: { id: 'user-sam', email: 'sam@example.com', displayName: 'Sam Rivera', isAdmin: true },
  member: { id: 'user-noor', email: 'noor@example.com', displayName: 'Noor Haddad', isAdmin: false },
} as const;

/** The agents every screen shares. Juniper is the one most agent screens open; Fern is a team's, so it can have a Slack bot.
 * Sage is only shared with Sam, so it is in the sidebar but not among the agents Sam manages. */
export const JUNIPER = 'agent-juniper';
export const FERN = 'agent-fern';
export const HAZEL = 'agent-hazel';
export const SAGE = 'agent-sage';

const resting = { now: null, counter: null, startedAt: null, stoppedReason: null } as const;
export const agents: WorkspaceAgent[] = [
  { id: JUNIPER, name: 'Juniper', state: 'resting', access: 'creator', sharedBy: null, ...resting },
  { id: FERN, name: 'Fern', state: 'resting', access: 'team', sharedBy: null, ...resting },
  { id: HAZEL, name: 'Hazel', state: 'resting', access: 'creator', sharedBy: null, ...resting },
  { id: SAGE, name: 'Sage', state: 'resting', access: 'audience', sharedBy: 'Noor Haddad', ...resting },
];

/** The chats the sidebar lists under every agent. */
export const pastChats: AgentDetail['past'] = [
  { id: 'chat-launch', title: 'Launch email draft', lastActivityAt: ago(12) },
  { id: 'chat-invoices', title: 'Overdue invoices this month', lastActivityAt: ago(3 * HOUR) },
  { id: 'chat-offsite', title: 'Offsite venues with a big enough room for all forty of us', lastActivityAt: ago(DAY) },
  { id: 'chat-notes', title: 'Notes from the Tuesday review', lastActivityAt: ago(4 * DAY) },
];

/** An agent that has not said anything yet. */
export function quietAgent(id: string): AgentDetail {
  return {
    agent: agents.find((a) => a.id === id) ?? agents[0]!,
    conversationId: null,
    thread: [],
    decisions: { status: 'ok' },
    past: pastChats,
    latest: pastChats[0]!,
    memory: { rules: { status: 'ok', doc: null }, factsAvailable: true, factsVisibility: 'personal' },
  };
}

export function meAnswer(user: SampleUser | null): Answers {
  return { 'GET /admin/me': user === null ? status(401) : { user: PEOPLE[user] } };
}

export const baseAnswers: Answers = {
  'GET /admin/bootstrap-status': { status: 'completed' satisfies BootstrapStatus },
  'GET /api/branding': { name: '', logoType: 'full', light: false, dark: false, version: '' } satisfies Branding,
  'GET /api/chat/agents': agents
    .filter((a) => a.access !== 'audience')
    .map((a) => ({ agentId: a.id, displayName: a.name, visibility: a.access === 'team' ? 'team' : 'personal' })) satisfies ChatAgentSummary[],
  'GET /api/workspace/state': { agents } satisfies BoardState,
  'GET /api/workspace/agents/:agentId': ({ url }: SampleRequest) => quietAgent(url.pathname.split('/')[4]!),
  'GET /api/workspace/agents/:agentId/connectors': {
    connectors: [],
    shared: false,
    manageable: true,
    sharedCredentials: false,
    connectorsSupported: true,
  } satisfies AgentConnectorsRead,
  'GET /api/workspace/decisions': { decisions: [] } satisfies DecisionsPage,
  'GET /api/workspace/grants': { grants: [] } satisfies GrantsPage,
  'GET /api/skill-offers': { offers: [] },
  'GET /api/skill-share-requests': { requests: [] },
  'GET /api/skill-share-refusals': { refusals: [] },
  'GET /api/workspace/self-changes': { changes: [] } satisfies SelfChangesResponse,
  'GET /api/workspace/tasks': { tasks: [], unavailableAgents: [] } satisfies TasksResponse,
};
