import type { AuthoredSkillListing, SkillSummary } from '@ax/skills';
import type { AgentAppsRead } from '@ax/apps-bridge-contract';
import type { AdminAgent } from '@/lib/admin';
import type { } from '@/lib/agent-slack';
import type { CatalogSkillListing, ConnectionsResponse } from '@/lib/connections';
import type { AgentDefaultState, RoutineConsent, RoutineListPage } from '@/lib/routines';
import type { AgentDetail } from '@/lib/workspace-api';
import type {
  AgentAbilitiesRead,
  AgentConnectorsRead,
  AgentRailData,
  FactMemoryPage,
  FactMemoryStatement,
} from '@/lib/workspace-types';
import type { Answers } from '../lib/answers';
import { ago, DAY, HOUR } from '../lib/clock';
import { JUNIPER, PEOPLE, quietAgent } from './base';

const juniper: AdminAgent = {
  id: JUNIPER,
  ownerId: PEOPLE.admin.id,
  ownerType: 'user',
  visibility: 'personal',
  displayName: 'Juniper',
  allowedTools: [],
  mcpConfigIds: [],
  model: 'default',
  skillAttachments: [],
  connectorAttachments: ['calendar', 'mail', 'tracker'],
  shared: true,
  isOwner: true,
  sharing: {
    audience: {
      kind: 'list',
      members: [
        { type: 'user', id: PEOPLE.member.id, displayName: PEOPLE.member.displayName },
        { type: 'user', id: 'user-ines', displayName: 'Ines Okafor' },
        { type: 'user', id: 'user-theo', displayName: 'Theo Lindqvist' },
      ],
    },
    owners: [
      { id: PEOPLE.admin.id, displayName: PEOPLE.admin.displayName, creator: true },
      { id: 'user-max', displayName: 'Maximiliana Featherstonehaugh-Villanueva', creator: false },
    ],
  },
  createdAt: ago(90 * DAY),
  updatedAt: ago(3 * DAY),
};

export const instructionsAnswers: Answers = {
  [`GET /api/workspace/agents/${JUNIPER}`]: {
    ...quietAgent(JUNIPER),
    memory: {
      rules: {
        status: 'ok',
        doc: {
          name: 'Instructions',
          scope: 'rules',
          body: `You help with launches and customer email.

- Write the way we talk: short sentences, no exclamation marks.
- Never put a price in an email unless Sam has confirmed it that day.
- Ask before anything goes out to more than ten people.
- If a customer sounds upset, draft a reply and tell me. Don't send it.`,
        },
      },
      factsAvailable: true,
      factsVisibility: 'personal',
    },
  } satisfies AgentDetail,
};

export const sharingAnswers: Answers = { [`GET /admin/agents/${JUNIPER}`]: { agent: juniper } };

export const connectorsAnswers: Answers = {
  [`GET /api/workspace/agents/${JUNIPER}/connectors`]: {
    connectors: [
      {
        id: 'calendar',
        name: 'Calendar',
        source: 'attached',
        editable: true,
        health: 'ok',
        signedIn: { account: 'sam@example.com', byName: 'Sam Rivera', byYou: true, at: ago(20 * DAY) },
        removable: true,
      },
      {
        id: 'mail',
        name: 'Mail',
        source: 'attached',
        editable: true,
        health: 'needs-reconnect',
        signedIn: { account: 'sam@example.com', byName: 'Sam Rivera', byYou: true, at: ago(60 * DAY) },
        removable: true,
      },
      {
        id: 'tracker',
        name: 'Project tracker for the launch, support and operations teams',
        source: 'attached',
        editable: true,
        health: 'needs-sign-in',
        setup: 'add-key',
        removable: true,
      },
    ],
    shared: false,
    manageable: true,
    sharedCredentials: false,
    connectorsSupported: true,
  } satisfies AgentConnectorsRead,
  [`GET /api/workspace/agents/${JUNIPER}/abilities`]: {
    abilities: { webSearch: true, readPages: true, runCode: false },
  } satisfies AgentAbilitiesRead,
  [`GET /api/workspace/agents/${JUNIPER}/rail`]: {
    activity: { status: 'ok', activity: null },
    permissions: {
      status: 'ok',
      rows: [
        {
          verdict: 'allow',
          capability: 'search the web',
          source: 'rule:web.search',
          provenance: 'catalog',
          described: true,
          conditional: false,
          effect: [],
          mechanicalLabel: null,
          theirDescription: null,
          theirName: null,
        },
      ],
      incomplete: false,
      unrestrictedTools: false,
    },
    grants: {
      status: 'ok',
      rows: [
        {
          ref: { grant: 'site', host: 'help.example.com' },
          verdict: 'allow',
          action: 'reach',
          label: 'help.example.com',
          source: 'grant:help.example.com',
          provenance: 'grant',
          grantedAt: ago(5 * DAY),
          grantedFor: null,
          revocable: true,
        },
      ],
      incomplete: false,
      shared: false,
    },
    counters: { status: 'ok', rows: [], windowDays: 7 },
  } satisfies AgentRailData,
};

export const appsAnswers: Answers = {
  [`GET /settings/apps/${JUNIPER}`]: {
    enabled: true,
    canManage: true,
    links: [
      {
        appId: 'app_launch_board',
        appName: 'Launch board',
        createdAt: ago(14 * DAY),
        grants: [
          {
            connectorId: 'calendar',
            connectorName: 'Calendar',
            mode: 'builder',
            tools: [
              { toolKey: 'mcp.c0123456789.list_events', name: 'list_events' },
              { toolKey: 'mcp.c0123456789.find_time', name: 'find_time' },
            ],
          },
        ],
      },
      {
        appId: 'app_feedback',
        appName: 'Customer feedback from the trial, grouped by what people asked for',
        createdAt: ago(3 * DAY),
        grants: [],
      },
    ],
    approvals: [],
  } satisfies AgentAppsRead,
  [`GET /api/workspace/agents/${JUNIPER}/connectors`]: connectorsAnswers[`GET /api/workspace/agents/${JUNIPER}/connectors`]!,
};

const fact = (id: string, about: string, relation: string, value: string, days: number): FactMemoryStatement => ({
  id,
  about,
  relation,
  value,
  when: ago(days * DAY),
  kind: 'world',
  savedBy: 'agent',
});

export const memoryAnswers: Answers = {
  [`POST /api/workspace/agents/${JUNIPER}/memory/recall`]: {
    statements: [
      { ...fact('fact-tone', 'Sam', 'prefers', 'short emails with no exclamation marks', 2), kind: 'opinion', savedBy: 'person' },
      fact('fact-launch', 'Scheduling page', 'launch_date', 'December 18', 3),
      { ...fact('fact-price', 'Scheduling page', 'price', 'not final until Ines signs it off', 5), audience: 'shared' },
      fact(
        'fact-offsite',
        'Offsite',
        'needs',
        'a room for forty people, step-free access, a kitchen we can use ourselves, and a train station within a twenty-minute walk',
        9,
      ),
      fact('fact-support', 'Support inbox', 'answered_by', 'Theo in the morning and Noor in the afternoon', 21),
    ],
    degraded: [],
    visibility: 'personal',
  } satisfies FactMemoryPage,
};

export const skillsAnswers: Answers = {
  [`GET /api/chat/connections/${JUNIPER}`]: {
    agentId: JUNIPER,
    skills: [
      {
        skillId: 'customer-email',
        description: 'Write customer email in our voice, and check the list before sending.',
        source: 'agent',
        removable: true,
      },
      {
        skillId: 'meeting-notes',
        description: 'Turn rough notes into decisions, owners and dates.',
        source: 'default',
        removable: false,
      },
      {
        skillId: 'quarterly-report-for-the-whole-company',
        description:
          'Pull the numbers from the shared sheet, compare them with last quarter, explain anything that moved by more than a tenth, and lay it all out on two pages.',
        source: 'user',
        removable: true,
      },
    ],
  } satisfies ConnectionsResponse,
  'GET /api/chat/catalog-skills': {
    skills: [
      {
        skillId: 'invoice-check',
        description: 'Match invoices to payments and list what is missing.',
        defaultAttached: false,
        connectors: [],
      },
      {
        skillId: 'travel-plans',
        description: 'Compare trains, flights and hotels for a trip.',
        defaultAttached: false,
        connectors: ['calendar'],
      },
    ] satisfies CatalogSkillListing[],
  },
  'GET /settings/skills': {
    skills: [
      {
        id: 'quarterly-report-for-the-whole-company',
        description: 'Pull the numbers from the shared sheet and lay them out on two pages.',
        version: 3,
        connectors: [],
        defaultAttached: false,
        updatedAt: ago(8 * DAY),
        scope: 'user',
        ownerUserId: PEOPLE.admin.id,
      },
    ] satisfies SkillSummary[],
  },
  'GET /settings/skills/authored': {
    skills: [
      {
        skillId: 'launch-checklist',
        agentId: JUNIPER,
        description: 'Walk through everything that has to be ready before a launch.',
        status: 'active',
      },
    ] satisfies AuthoredSkillListing[],
  },
};

export const housekeepingAnswers: Answers = {
  [`GET /settings/routines/${JUNIPER}/consent`]: { enabled: true, revision: 'revision-2' } satisfies RoutineConsent,
  [`GET /settings/routines/${JUNIPER}/defaults`]: {
    defaults: [
      { defaultRoutineId: 'skill-reflection', name: 'Skill self-improvement', enabled: true },
      { defaultRoutineId: 'tidy-files', name: 'Tidy up old files', enabled: true },
      { defaultRoutineId: 'weekly-look-back', name: 'Look back over the week and note anything worth remembering', enabled: false },
    ] satisfies AgentDefaultState[],
  },
  [`GET /settings/routines/${JUNIPER}`]: {
    routines: [
      {
        agentId: JUNIPER,
        routineId: 'routine-tidy',
        revision: 'revision-4',
        ownedByCaller: true,
        origin: 'default',
        defaultRoutineId: 'tidy-files',
        name: 'Tidy up old files',
        description: 'Moves files nobody has opened in a month into an archive folder.',
        promptBody: 'Move files that have not been opened in 30 days into the archive folder.',
        enabled: true,
        schedule: { kind: 'interval', every: '24h' },
        webhook: null,
        activeHours: null,
        silenceToken: null,
        silenceMaxChars: 300,
        conversation: 'per-fire',
        kind: 'repeat',
        goodWhen: null,
        nextRunAt: ago(-16 * HOUR),
        lastRunAt: ago(8 * HOUR),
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
      },
    ],
    unreadable: [],
  } satisfies RoutineListPage,
};
