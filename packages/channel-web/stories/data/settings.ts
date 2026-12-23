import type { AuthoredSkillListing, CatalogRequest, SkillDetail, SkillSummary } from '@ax/skills';
import type { AdminAgent, AgentIdentity, AgentModelList, AgentToolCatalog, AuthoredSkill, Team } from '@/lib/admin';
import type { ChatAgentSummary } from '@/lib/agents';
import type { AllAllowedSite, CatalogSkillListing, ConnectionSkill, ConnectionsResponse } from '@/lib/connections';
import type { ConnectorSummary } from '@/lib/connectors';
import type { DefaultRoutineSummary } from '@/lib/default-routines';
import type { RememberedSite } from '@/lib/remembered-sites';
import type { AgentDefaultState, Routine, RoutineListPage } from '@/lib/routines';
import { BYTES_PER_MB, type AdminStorage, type MyStorage, type StorageOwner, type UnusedFiles } from '@/lib/storage-api';
import type { Answers, SampleRequest } from '../lib/answers';
import { ago, DAY, HOUR } from '../lib/clock';
import { FERN, HAZEL, JUNIPER, PEOPLE, SAGE } from './base';

const lastSegment = ({ url }: SampleRequest): string => url.pathname.split('/').at(-1)!;

const connectors = [
  { id: 'calendar', name: 'Calendar', description: 'Read and add events.' },
  { id: 'help-desk', name: 'Help desk', description: 'Read and answer customer tickets.' },
  { id: 'team-drive', name: 'Team drive', description: 'Find and read shared documents.' },
].map((c) => ({ ...c, usageNote: '', keyMode: 'workspace', createdAt: ago(60 * DAY), updatedAt: ago(20 * DAY) })) satisfies ConnectorSummary[];

/* Skills */

const catalog: CatalogSkillListing[] = [
  { skillId: 'brand-voice', description: 'Write in our voice: short sentences, plain words, no exclamation marks.', defaultAttached: true, connectors: [] },
  { skillId: 'meeting-notes', description: 'Turn a transcript into decisions, owners and dates.', defaultAttached: false, connectors: ['calendar'] },
  { skillId: 'ticket-triage', description: 'Sort new support tickets by urgency and suggest a first reply.', defaultAttached: false, connectors: ['help-desk'] },
  {
    skillId: 'quarterly-business-review-slides-and-talking-points',
    description: 'Build the quarterly review from the shared numbers: one slide per team, a page of talking points, and a list of the questions people are likely to ask.',
    defaultAttached: false,
    connectors: ['team-drive'],
  },
  { skillId: 'expense-check', description: 'Check a receipt against the travel policy before it is filed.', defaultAttached: false, connectors: [] },
];

const listing = (id: string) => catalog.find((c) => c.skillId === id)!;
const installed: ConnectionSkill[] = [
  { skillId: 'brand-voice', description: listing('brand-voice').description, source: 'default', removable: false },
  { skillId: 'meeting-notes', description: listing('meeting-notes').description, source: 'user', removable: true },
  { skillId: 'ticket-triage', description: listing('ticket-triage').description, source: 'agent', removable: false },
  {
    skillId: 'weekly-customer-update',
    description: 'Collect the week’s shipped work and draft the Friday email to customers.',
    source: 'user',
    removable: true,
  },
];

const ownSkill: SkillSummary = {
  id: 'weekly-customer-update',
  description: 'Collect the week’s shipped work and draft the Friday email to customers.',
  version: 3,
  connectors: ['team-drive'],
  defaultAttached: false,
  updatedAt: ago(2 * DAY),
  scope: 'user',
  ownerUserId: PEOPLE.admin.id,
};

const ownSkills: SkillSummary[] = [
  ownSkill,
  {
    ...ownSkill,
    id: 'supplier-comparison-for-the-new-office-kitchen-and-meeting-rooms',
    description: 'Compare quotes on price, delivery time and warranty, and say which one to pick.',
    version: 1,
    connectors: [],
    updatedAt: ago(9 * DAY),
  },
];

const authored: AuthoredSkillListing[] = [
  { skillId: 'invoice-follow-up', agentId: FERN, description: 'Chase an overdue invoice politely, three times at most.', status: 'active' },
  { skillId: 'room-booking', agentId: JUNIPER, description: 'Find a free room and hold it for an hour.', status: 'pending' },
];

const requests: CatalogRequest[] = [
  {
    requestId: 'request-onboarding',
    kind: 'share',
    skillId: 'new-starter-checklist',
    requestedByUserId: PEOPLE.member.id,
    sourceOwnerUserId: PEOPLE.member.id,
    status: 'pending',
    description: 'Prepare accounts, a desk and a first-week plan for a new starter.',
    createdAt: ago(5 * HOUR),
    manifestYaml: 'name: new-starter-checklist\ndescription: Prepare a first-week plan.\nversion: 1\n',
    bodyMd: 'Ask for the start date, then work through the list.',
    files: [],
  },
];

const skillAnswers = (skills: {
  installed: ConnectionSkill[];
  catalog: CatalogSkillListing[];
  own: SkillSummary[];
  authored: AuthoredSkillListing[];
  requests: CatalogRequest[];
}): Answers => ({
  'GET /api/chat/connections/:agentId': (req: SampleRequest) =>
    ({ agentId: lastSegment(req), skills: skills.installed }) satisfies ConnectionsResponse,
  'GET /api/chat/catalog-skills': { skills: skills.catalog },
  'GET /settings/skills': { skills: skills.own },
  'GET /settings/skills/authored': { skills: skills.authored },
  'GET /admin/catalog/requests': { requests: skills.requests },
});

export const manySkills = skillAnswers({ installed, catalog, own: ownSkills, authored, requests });
export const noSkills = skillAnswers({ installed: [], catalog: [], own: [], authored: [], requests: [] });

/** What Noor sees: an agent and a skill of Noor's own, and no admin requests answered. */
export const memberSkills: Answers = {
  'GET /api/chat/agents': [{ agentId: SAGE, displayName: 'Sage', visibility: 'personal' }] satisfies ChatAgentSummary[],
  'GET /api/chat/connections/:agentId': { agentId: SAGE, skills: installed } satisfies ConnectionsResponse,
  'GET /api/chat/catalog-skills': { skills: catalog },
  'GET /settings/skills': { skills: ownSkills.map((s) => ({ ...s, ownerUserId: PEOPLE.member.id })) },
  'GET /settings/skills/authored': { skills: [] },
};

export const editSkill: Answers = {
  'GET /settings/connectors': { connectors },
  'GET /settings/skills/:skillId': {
    ...ownSkill,
    manifestYaml: `name: ${ownSkill.id}\ndescription: ${ownSkill.description}\nversion: 3\nconnectors:\n  - team-drive\n`,
    bodyMd: [
      '1. Read this week’s notes in the shared drive.',
      '2. Pick the three changes customers will notice most.',
      '3. Write one short paragraph for each, with the benefit first.',
      '4. Leave the draft for review. Never send it yourself.',
    ].join('\n'),
    files: [{ path: 'references/last-update.md', contents: 'Last week: faster search, and a clearer invoice page.' }],
  } satisfies SkillDetail,
};

/* Sites */

export const manySites: Answers = {
  'GET /api/chat/allowed-sites': {
    grants: [
      ...[JUNIPER, HAZEL].map((agentId) => ({ host: 'docs.example.com', agentId, grantedAt: ago(30 * DAY) })),
      { host: 'rates.example.org', agentId: HAZEL, grantedAt: ago(6 * DAY) },
      { host: 'status.example.net', agentId: JUNIPER, grantedAt: ago(2 * DAY) },
      { host: 'downloads.public-records-and-planning-applications.example.org', agentId: JUNIPER, grantedAt: ago(DAY) },
    ] satisfies AllAllowedSite[],
  },
  'GET /api/chat/remembered-sites': {
    sites: [
      { host: 'handbook.example.com', scope: 'global', rememberedAt: ago(45 * DAY) },
      { host: 'news.example.org', scope: 'user', rememberedAt: ago(3 * DAY) },
      { host: 'travel.example.net', scope: 'user', rememberedAt: ago(4 * HOUR) },
      { host: 'archive.regional-business-and-trade-statistics.example.org', scope: 'user', rememberedAt: ago(25) },
    ] satisfies RememberedSite[],
  },
};

export const noSites: Answers = {
  'GET /api/chat/allowed-sites': { grants: [] },
  'GET /api/chat/remembered-sites': { sites: [] },
};

/* Agents */

const models: AgentModelList = {
  models: [
    { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6', kind: 'either' },
    { id: 'anthropic/claude-opus-4-7', label: 'Claude Opus 4.7', kind: 'default' },
  ],
  defaultModel: 'anthropic/claude-sonnet-4-6',
};

const juniper: AdminAgent = {
  id: JUNIPER,
  ownerId: PEOPLE.admin.id,
  ownerType: 'user',
  visibility: 'personal',
  displayName: 'Juniper',
  allowedTools: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'web_search', 'web_extract', 'memory_search', 'artifact_publish'],
  mcpConfigIds: [],
  model: 'anthropic/claude-sonnet-4-6',
  skillAttachments: [
    { skillId: 'meeting-notes', credentialBindings: {} },
    { skillId: 'ticket-triage', credentialBindings: {} },
  ],
  connectorAttachments: ['calendar', 'help-desk'],
  createdAt: ago(90 * DAY),
  updatedAt: ago(3 * DAY),
};

const adminAgents: AdminAgent[] = [
  juniper,
  { ...juniper, id: FERN, displayName: 'Fern', ownerId: 'team-finance', ownerType: 'team', visibility: 'team', skillAttachments: [], connectorAttachments: [] },
  { ...juniper, id: HAZEL, displayName: 'Hazel', skillAttachments: [], connectorAttachments: [] },
  { ...juniper, id: 'agent-front-desk', displayName: 'Front desk', ownerId: 'team-office', ownerType: 'team', visibility: 'team' },
  { ...juniper, id: 'agent-board', displayName: 'Board report preparation, follow-up questions and meeting scheduling' },
];

export const manyAgents: Answers = { 'GET /admin/agents': { agents: adminAgents } };
export const noAgents: Answers = { 'GET /admin/agents': { agents: [] } };

export const editAgent: Answers = {
  'GET /admin/agents/:agentId': { agent: juniper },
  'GET /admin/agents/:agentId/identity': {
    identity: 'I’m Juniper. I look after customer updates, meeting notes and the shared calendar for the team.',
    soul: 'Be brief and kind. Say when you are not sure. Ask before anything goes to a customer.',
  } satisfies AgentIdentity,
  'GET /admin/agents/:agentId/authored-skills': {
    skills: [
      {
        id: 'room-booking',
        description: 'Find a free room and hold it for an hour.',
        version: 1,
        bodyMd: 'Check the calendar first, then hold the smallest room that fits.',
        hasForbiddenCapabilities: false,
      },
    ] satisfies AuthoredSkill[],
  },
  'GET /admin/agents/models': models,
  'GET /admin/agents/tools': {
    tools: [
      'routine_create', 'routine_delete', 'routine_fire_now', 'routine_get', 'routine_list', 'routine_update',
      'memory_note', 'memory_recall', 'memory_search', 'web_extract', 'web_search', 'artifact_publish', 'show_visual',
    ],
    builtins: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'],
  } satisfies AgentToolCatalog,
  'GET /admin/teams': {
    teams: [{ id: 'team-office', displayName: 'Office', createdBy: PEOPLE.admin.id, createdAt: ago(200 * DAY) }] satisfies Team[],
  },
  'GET /admin/skills': {
    skills: catalog.map((c) => ({
      id: c.skillId,
      description: c.description,
      version: 1,
      connectors: c.connectors,
      defaultAttached: c.defaultAttached,
      updatedAt: ago(14 * DAY),
      scope: 'global' as const,
    })) satisfies SkillSummary[],
  },
};

/* Routines */

export const INVOICE_ROUTINE = 'routine-invoices';

const invoices: Routine = {
  agentId: FERN,
  routineId: INVOICE_ROUTINE,
  revision: 'revision-4',
  ownedByCaller: true,
  origin: 'authored',
  defaultRoutineId: null,
  name: 'Overdue invoice check',
  description: 'A short list of who still owes us',
  promptBody: 'Look for invoices more than 14 days overdue.\nList the customer, the amount and the last time we wrote.\nDraft a reminder for each one, and leave them for me to send.',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 8 * * 1-5', tz: 'Europe/London' },
  webhook: null,
  activeHours: null,
  silenceToken: null,
  silenceMaxChars: 300,
  conversation: 'per-fire',
  kind: 'repeat',
  goodWhen: null,
  nextRunAt: ago(-22 * HOUR),
  lastRunAt: ago(2 * HOUR),
  lastStatus: 'ok',
  lastError: null,
  lastWarning: null,
  permissions: { edit: true, stop: true, fire: true, manageSecret: true },
  task: null,
  noRecentUpdate: null,
  steps: [],
  finishBy: null,
  finishByTimeZone: null,
  done: null,
};

const routinesByAgent: Record<string, Routine[]> = {
  [JUNIPER]: [
    {
      ...invoices,
      agentId: JUNIPER,
      routineId: 'routine-monday',
      name: 'Monday plan',
      schedule: { kind: 'cron', expr: '30 8 * * 1', tz: 'Europe/London' },
    },
    {
      ...invoices,
      agentId: JUNIPER,
      routineId: 'routine-reviews',
      name: 'Read new customer reviews and tell me about anything that needs an answer today',
      schedule: { kind: 'interval', every: '4h' },
    },
  ],
  [FERN]: [
    invoices,
    {
      ...invoices,
      routineId: 'routine-payments',
      name: 'Match a new payment',
      schedule: null,
      webhook: { kind: 'webhook', path: '/payments' },
      enabled: false,
      nextRunAt: null,
    },
  ],
};

const routineAnswers = (byAgent: Record<string, Routine[]>, defaults: DefaultRoutineSummary[]): Answers => ({
  'GET /settings/routines/:agentId': (req: SampleRequest) =>
    ({ routines: byAgent[lastSegment(req)] ?? [], unreadable: [] }) satisfies RoutineListPage,
  'GET /settings/routines/:agentId/defaults': {
    defaults: defaults.map((d) => ({ defaultRoutineId: d.defaultRoutineId, name: d.name, enabled: d.enabled })) satisfies AgentDefaultState[],
  },
  'GET /admin/routines/defaults': { defaults },
});

export const manyRoutines = routineAnswers(routinesByAgent, [
  {
    defaultRoutineId: 'skill-reflection',
    name: 'skill-reflection',
    description: 'Review recent work and write a skill for anything repeated.',
    trigger: { kind: 'interval', every: '24h' },
    enabled: true,
    updatedAt: ago(12 * DAY),
  },
]);
export const noRoutines = routineAnswers({}, []);

export const editRoutine: Answers = { 'GET /settings/routines/:agentId/:routineId': { routine: invoices } };

/* Storage */

const mb = (n: number): number => n * BYTES_PER_MB;

const owner = (
  who: Pick<StorageOwner, 'ownerId' | 'displayName' | 'email'>,
  workspaceMb: number,
  fileMb: number,
  rest: Partial<Pick<StorageOwner, 'kind' | 'status'>> = {},
): StorageOwner => ({
  kind: 'person',
  status: 'ok',
  ...who,
  usedBytes: mb(workspaceMb + fileMb),
  workspaceBytes: mb(workspaceMb),
  fileBytes: mb(fileMb),
  ...rest,
});

const owners: StorageOwner[] = [
  owner({ ownerId: PEOPLE.member.id, displayName: PEOPLE.member.displayName, email: PEOPLE.member.email }, 1300, 3100, { status: 'near-limit' }),
  owner({ ownerId: PEOPLE.admin.id, displayName: PEOPLE.admin.displayName, email: PEOPLE.admin.email }, 620, 1480),
  owner({ ownerId: 'team:team-office', displayName: 'Office, facilities and front desk for both buildings', email: null }, 210, 540, { kind: 'team' }),
  owner({ ownerId: 'user-accounts', displayName: null, email: 'accounts-payable-and-receivable@example.com' }, 40, 85),
];

const limits = { limitMb: 5120, warnPercent: 80 };

const storageAnswers = (mine: Pick<MyStorage, 'workspaceBytes' | 'fileBytes'>, everyone: StorageOwner[], unused: UnusedFiles): Answers => ({
  'GET /settings/storage': {
    ...mine,
    usedBytes: mine.workspaceBytes + mine.fileBytes,
    limitBytes: mb(limits.limitMb),
    warnBytes: mb((limits.limitMb * limits.warnPercent) / 100),
    status: 'ok',
  } satisfies MyStorage,
  'GET /admin/storage': {
    limits,
    defaults: limits,
    bounds: { limitMb: { min: 64, max: 10_485_760 }, warnPercent: { min: 1, max: 99 } },
    owners: everyone,
    ownerCount: everyone.length,
    totalBytes: everyone.reduce((sum, o) => sum + o.usedBytes, 0),
  } satisfies AdminStorage,
  'GET /admin/storage/cleanup': unused,
});

export const usedStorage = storageAnswers({ workspaceBytes: mb(620), fileBytes: mb(1480) }, owners, {
  report: { at: ago(40), wouldRetire: 18, wouldRetireBytes: mb(96) },
});
export const noStorage = storageAnswers({ workspaceBytes: 0, fileBytes: 0 }, [], { report: null });
