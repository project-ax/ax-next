import type { SkillDetail, SkillSummary } from '@ax/skills';
import type { AuthProviderEntry } from '@/lib/auth-providers';
import type { Branding } from '@/lib/branding';
import type { DirectoryEntry, DirectoryPage } from '@/lib/connector-directory';
import type { ToolPermissions } from '@/lib/connector-tool-permissions';
import type { AuthoredProposal, Connector, ConnectorSummary } from '@/lib/connectors';
import type { OAuthDiscovery } from '@/lib/connectors-oauth';
import type { CredentialMeta } from '@/lib/credentials';
import type { Team } from '@/lib/admin';
import type { CatalogProvider, ModelPolicy } from '@/lib/models-admin';
import type { UsageReport, UsageUser } from '@/lib/usage-admin';
import { status, type Answers, type SampleRequest } from '../lib/answers';
import { ago, DAY, HOUR } from '../lib/clock';
import { PEOPLE } from './base';

function summary(id: string, name: string, keyMode: ConnectorSummary['keyMode'], days: number): ConnectorSummary {
  return {
    id,
    name,
    description: '',
    usageNote: '',
    keyMode,
    canEdit: true,
    createdAt: ago(days * DAY),
    updatedAt: ago(days * DAY),
  };
}

const connectors: ConnectorSummary[] = [
  summary('help-desk', 'Help desk', 'workspace', 3),
  summary('team-calendar', 'Team calendar', 'personal', 12),
  summary('invoicing', 'Invoicing', 'workspace', 20),
  summary('supplier-catalog', 'Supplier catalog and price lists for the spring and summer ranges', 'personal', 41),
];

/** Each connector in full: one web server each. The help desk sends a key in a header. */
function full(c: ConnectorSummary): Connector {
  const host = `${c.id}.example.com`;
  return {
    ...c,
    capabilities: {
      allowedHosts: [host],
      credentials:
        c.id === 'help-desk'
          ? [{ slot: 'HELP_DESK_KEY', kind: 'api-key', headerName: 'X-Help-Desk-Key', server: c.id }]
          : [{ slot: 'MCP_OAUTH', kind: 'oauth', server: c.id }],
      mcpServers: [{ name: c.id, transport: 'http', url: `https://${host}/mcp`, allowedHosts: [], credentials: [] }],
      packages: { npm: [], pypi: [] },
    },
  };
}

const request: AuthoredProposal = {
  connectorId: 'parcel-tracking',
  name: 'Parcel tracking',
  usageNote: 'Look up where a customer order is.',
  keyMode: 'personal',
  proposal: {
    allowedHosts: [],
    credentials: [],
    mcpServers: [
      { name: 'parcel-tracking', transport: 'http', url: 'https://parcels.example.com/mcp', allowedHosts: [], credentials: [] },
    ],
    packages: { npm: [], pypi: [] },
  },
  updatedAt: ago(2 * HOUR),
  proposedBy: { userId: PEOPLE.member.id, label: PEOPLE.member.displayName },
};

function listing(id: string, title: string, over: Partial<DirectoryEntry>): DirectoryEntry {
  return {
    id: `com.example/${id}`,
    title,
    description: '',
    publisher: 'example.com',
    publisherProof: 'domain',
    url: `https://${id}.example.com/mcp`,
    auth: 'none',
    version: '1.4.0',
    updatedAt: ago(6 * DAY),
    ...over,
  };
}

const listings: DirectoryEntry[] = [
  listing('team-calendar', 'Team calendar', {
    description: 'Read and change events on a shared calendar.',
    auth: 'signin',
  }),
  listing('room-calendar', 'Room calendar', {
    description: 'See which meeting rooms are free and book one.',
    auth: 'key',
    keyHeader: 'X-Room-Key',
  }),
  listing('holiday-calendar', 'Public holiday calendar for every region we ship to, with school breaks', {
    description: 'Look up public holidays by country and region, so delivery dates and shifts can be planned around them.',
    publisher: 'noor-builds',
    publisherProof: 'account',
  }),
];

const directory = ({ url }: SampleRequest): DirectoryPage => ({
  enabled: true,
  entries: url.searchParams.get('q') === '' ? [] : listings,
  syncedAt: ago(5 * HOUR),
  stale: false,
  verifiedOnly: false,
});

export const connectorAnswers: Answers = {
  'GET /admin/connectors': { connectors },
  'GET /admin/connectors/:id': ({ url }: SampleRequest) => ({
    connector: full(connectors.find((c) => url.pathname.endsWith(`/${c.id}`))!),
  }),
  'GET /admin/connectors/authored': { drafts: [request] },
  'GET /admin/connectors/directory': directory,
};

export const noConnectors: Answers = {
  'GET /admin/connectors': { connectors: [] },
  'GET /admin/connectors/authored': { drafts: [] },
  'GET /admin/connectors/directory': directory,
};

const tool = (name: string, title: string, description: string, readOnly: boolean): ToolPermissions['tools'][number] => ({
  toolKey: `mcp.help-desk.${name}`,
  name,
  title,
  description,
  readOnly,
  outward: !readOnly,
});

export const editConnector: Answers = {
  ...connectorAnswers,
  'GET /admin/connectors/help-desk/tool-permissions': {
    status: 'ok',
    checkedAt: ago(30),
    tools: [
      tool('search_tickets', 'Search tickets', 'Finds tickets by words, customer or status.', true),
      tool('read_ticket', 'Read a ticket', 'Reads one ticket and its replies.', true),
      tool('reply', 'Reply to a customer', 'Sends a reply to the customer on a ticket.', false),
      tool('merge', 'Merge duplicate tickets from the same customer into the oldest one', 'Joins tickets together.', false),
      tool('delete_ticket', 'Delete a ticket', 'Removes a ticket for good.', false),
    ],
    defaults: [
      { toolKey: 'mcp.help-desk.search_tickets', verdict: 'allow' },
      { toolKey: 'mcp.help-desk.read_ticket', verdict: 'allow' },
      { toolKey: 'mcp.help-desk.reply', verdict: 'hold' },
      { toolKey: 'mcp.help-desk.merge', verdict: 'hold' },
      { toolKey: 'mcp.help-desk.delete_ticket', verdict: 'deny' },
    ],
  } satisfies ToolPermissions,
  'GET /api/connectors/oauth/client-metadata': {
    client_id: 'https://ax.example.com/api/connectors/oauth/client-metadata',
    redirect_uris: ['https://ax.example.com/api/connectors/oauth/callback'],
  },
  'POST /api/connectors/oauth/discover-hosts': { hosts: ['help-desk.example.com'], auth: 'other' } satisfies OAuthDiscovery,
};

export const modelKeys: Answers = {
  'GET /admin/credentials': {
    credentials: [
      { scope: 'global', ownerId: null, ref: 'provider:anthropic', kind: 'api-key', createdAt: ago(40 * DAY) },
    ] satisfies CredentialMeta[],
  },
};

const HAIKU = 'anthropic/claude-haiku-4-5';
const SONNET = 'anthropic/claude-sonnet-4-6';
const OPUS = 'anthropic/claude-opus-4-7';
const LONG_NAME = 'openrouter/example/long-context-preview';

const catalog: CatalogProvider[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    status: 'live',
    fetchedAt: ago(20),
    models: [
      { ref: OPUS, label: 'Claude Opus 4.7' },
      { ref: SONNET, label: 'Claude Sonnet 4.6' },
      { ref: HAIKU, label: 'Claude Haiku 4.5' },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    status: 'live',
    fetchedAt: ago(20),
    models: [
      { ref: LONG_NAME, label: 'Example Labs: Long Context Preview for very large documents (free tier)' },
      { ref: 'openrouter/example/small', label: 'Example Labs: Small' },
    ],
  },
];

export const modelAnswers: Answers = {
  'GET /admin/models/catalog': { providers: catalog },
  'GET /admin/models/policy': {
    source: 'admin',
    version: 4,
    allowed: [SONNET, OPUS, HAIKU, LONG_NAME],
    default: SONNET,
    updatedAt: ago(9 * DAY),
    updatedBy: PEOPLE.admin.id,
  } satisfies ModelPolicy,
  'GET /admin/settings/fast-model': { value: HAIKU },
};

export const signInMethods: Answers = {
  'GET /admin/auth/providers': {
    providers: [
      {
        kind: 'google',
        clientId: 'sample-google-client-for-the-whole-example-company.apps.example.com',
        discoveryUrl: null,
        allowedDomains: 'example.com',
        enabled: true,
        createdAt: ago(90 * DAY),
        updatedAt: ago(30 * DAY),
      },
      {
        kind: 'github',
        clientId: 'sample-github-client',
        discoveryUrl: null,
        allowedDomains: null,
        enabled: false,
        createdAt: ago(60 * DAY),
        updatedAt: ago(60 * DAY),
      },
    ] satisfies AuthProviderEntry[],
  },
};

const team = (id: string, displayName: string, days: number): Team => ({
  id,
  displayName,
  createdBy: PEOPLE.admin.id,
  createdAt: ago(days * DAY),
});

export const teamAnswers: Answers = {
  'GET /admin/teams': {
    teams: [
      team('team-support', 'Customer support', 80),
      team('team-finance', 'Finance', 64),
      team('team-events', 'Events, partnerships and everyone helping with the spring launch', 15),
    ],
  },
};

export const branded: Answers = {
  'GET /api/branding': { name: 'Larkfield', logoType: 'full', light: false, dark: false, version: '3' } satisfies Branding,
};

const limits = { dailySpendUsd: 20, fleetDailySpendUsd: 150, turnsPerHour: 60, assumedTurnCostUsd: 0.05 };

function used(userId: string, displayName: string, email: string, spendUsd: number, turns: number): UsageUser {
  return {
    userId,
    displayName,
    email,
    turnsLastHour: Math.round(turns / 12),
    turnsLast24h: turns,
    inputTokens: turns * 9_000,
    outputTokens: turns * 700,
    cacheReadTokens: turns * 30_000,
    cacheWriteTokens: turns * 2_000,
    spendUsd,
    status: 'ok',
    suspended: null,
  };
}

const { admin, member } = PEOPLE;

export const usage: Answers = {
  'GET /admin/usage': {
    windowHours: 24,
    truncated: false,
    limits,
    totals: { turns: 403, spendUsd: 46.35, users: 4 },
    users: [
      { ...used(member.id, member.displayName, member.email, 18.4, 164), status: 'near-limit' },
      used(admin.id, admin.displayName, admin.email, 14.2, 121),
      used('user-alexandria', 'Alexandria Montgomery-Winterbourne', 'alexandria.montgomery-winterbourne@example.com', 9.15, 74),
      {
        ...used('user-theo', 'Theo Lindqvist', 'theo@example.com', 4.6, 44),
        status: 'suspended',
        suspended: { at: ago(3 * HOUR), by: admin.id, note: 'Paused while we look into a task that kept repeating.' },
      },
    ],
    prices: [
      {
        model: SONNET,
        inputUsdPerMillion: 3,
        outputUsdPerMillion: 15,
        cacheReadUsdPerMillion: 0.3,
        cacheWriteUsdPerMillion: 3.75,
      },
    ],
    fleetBlocked: false,
  } satisfies UsageReport,
};

function skill(id: string, description: string, days: number, connectors: string[] = []): SkillSummary {
  return { id, description, version: 1, connectors, defaultAttached: false, updatedAt: ago(days * DAY), scope: 'global' };
}

const ticketTriage = skill('ticket-triage', 'Sort new support tickets by urgency and suggest a first reply.', 6, ['help-desk']);

export const companySkills: Answers = {
  'GET /admin/skills': {
    skills: [
      skill('brand-voice', 'Write in our voice: short sentences, plain words, no exclamation marks.', 30),
      skill('expense-check', 'Check a receipt against the travel policy before it is filed.', 9),
      skill(
        'quarterly-business-review-slides-and-talking-points',
        'Build the quarterly review from the shared numbers: one slide per team, a page of talking points, and a list of the questions people are likely to ask.',
        14,
      ),
      ticketTriage,
    ],
  },
};

export const noCompanySkills: Answers = { 'GET /admin/skills': { skills: [] } };

export const skillNameTaken: Answers = {
  'GET /settings/connectors': { connectors },
  'POST /admin/skills': status(409, { error: "the company already has a skill 'ticket-triage'", code: 'skill-exists' }),
};

export const editCompanySkill: Answers = {
  'GET /settings/connectors': { connectors },
  'GET /admin/skills/ticket-triage': {
    ...ticketTriage,
    manifestYaml: `name: ticket-triage\ndescription: ${ticketTriage.description}\nversion: 1\nconnectors:\n  - help-desk\n`,
    bodyMd: [
      '1. Read the whole thread, not only the last message.',
      '2. Put outages first, whoever wrote.',
      '3. Then anyone who has waited more than four hours.',
      '4. Draft a first reply. Never send it yourself.',
    ].join('\n'),
    files: [{ path: 'references/first-reply.md', contents: 'Thanks for flagging this. We’re looking into it, and we’ll write again by 3 PM today.' }],
  } satisfies SkillDetail,
};
