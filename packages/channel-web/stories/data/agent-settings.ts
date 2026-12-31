import type { AgentAppsRead } from '@ax/apps-bridge-contract';
import type { AdminAgent } from '@/lib/admin';
import type { } from '@/lib/agent-slack';
import type { AgentDefaultState, RoutineConsent, RoutineListPage } from '@/lib/routines';
import type { AgentDetail } from '@/lib/workspace-api';
import type {
  AgentAbilitiesRead,
  AgentConnectorsRead,
  AgentConnectorTool,
  AgentConnectorToolsRead,
  AgentRailData,
  FactMemoryPage,
  FactMemoryStatement,
} from '@/lib/workspace-types';
import type { Answers } from '../lib/answers';
import { ago, DAY, HOUR } from '../lib/clock';
import { connectorAnswers } from './admin';
import { HAZEL, JUNIPER, PEOPLE, quietAgent } from './base';

const juniper: AdminAgent = {
  id: JUNIPER,
  ownerId: PEOPLE.admin.id,
  ownerType: 'user',
  visibility: 'personal',
  displayName: 'Juniper',
  allowedTools: [],
  mcpConfigIds: [],
  model: 'default',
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

const calendarTool = (
  name: string,
  title: string,
  readOnly: boolean,
  verdict: AgentConnectorTool['verdict'],
): AgentConnectorTool => ({
  toolKey: `mcp.calendar.${name}`,
  title,
  description: '',
  readOnly,
  outward: !readOnly,
  verdict,
  ceiling: 'allow',
});

/** One connector, opened from the list. */
export const connectorDetailsAnswers: Answers = {
  ...connectorsAnswers,
  [`GET /api/workspace/agents/${JUNIPER}/connectors/calendar/tools`]: {
    connector: { id: 'calendar', name: 'Calendar', access: 'personal' },
    status: 'ok',
    checkedAt: ago(1 * HOUR),
    possiblyIncomplete: false,
    tools: [
      calendarTool('list_events', 'List events', true, 'allow'),
      calendarTool('find_time', 'Find a time that works for everyone, across time zones and working hours', true, 'allow'),
      calendarTool('create_event', 'Create an event', false, 'hold'),
      calendarTool('delete_event', 'Delete an event', false, 'deny'),
    ],
  } satisfies AgentConnectorToolsRead,
};

/** What the workspace offers, less what the agent has. */
export const addConnectorAnswers: Answers = { ...connectorsAnswers, ...connectorAnswers };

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

const provided = (defaultRoutineId: string, name: string, state: Partial<AgentDefaultState> = {}): AgentDefaultState => ({
  defaultRoutineId,
  name,
  enabled: true,
  workspaceEnabled: true,
  available: true,
  ...state,
});
const agentDefaults = (state: Partial<AgentDefaultState> = {}) => [provided('skill-reflection', 'skill-reflection', state)];

/** Hazel is Sam’s alone, so it may suggest skills. */
const advanced = (state: Partial<AgentDefaultState> = {}): Answers => ({
  [`GET /settings/routines/${HAZEL}/consent`]: { enabled: true, revision: 'revision-1' } satisfies RoutineConsent,
  [`GET /settings/routines/${HAZEL}/defaults`]: { defaults: [...agentDefaults(state), provided('tidy-files', 'Tidy up old files')] },
  [`GET /settings/routines/${HAZEL}`]: { routines: [], unreadable: [] } satisfies RoutineListPage,
  [`GET /admin/agents/${HAZEL}`]: {
    agent: { ...juniper, id: HAZEL, displayName: 'Hazel', shared: false, sharing: { audience: { kind: 'just-me' }, owners: juniper.sharing!.owners.slice(0, 1) } } satisfies AdminAgent,
  },
});
export const advancedAnswers = advanced();
export const suggestionsOffForAll = advanced({ workspaceEnabled: false });

export const housekeepingAnswers: Answers = {
  [`GET /settings/routines/${JUNIPER}/consent`]: { enabled: true, revision: 'revision-2' } satisfies RoutineConsent,
  [`GET /settings/routines/${JUNIPER}/defaults`]: {
    defaults: [
      // `skill-reflection` is the look-back behind `Suggest skills`: this page doesn't list it.
      ...agentDefaults({ available: false }),
      provided('tidy-files', 'Tidy up old files'),
      provided('meeting-agendas', 'Check that this week’s meetings have an agenda, and list the ones without', { enabled: false }),
    ],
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
