import type { AgentSlackStatus } from '@/lib/agent-slack';
import type { SlackStatus } from '@/lib/slack-admin';
import type { SlackBotRequestList } from '@/lib/slack-bot-requests';
import type { AdminSlackBot } from '@/lib/slack-bots-admin';
import type { AgentConnectorsRead } from '@/lib/workspace-types';
import { status, type Answers } from '../lib/answers';
import { ago, DAY, HOUR } from '../lib/clock';
import { FERN, PEOPLE } from './base';

const { admin, member } = PEOPLE;

/** An install id has exactly 22 characters. */
const FERN_INSTALL = 'sample-install-fern-01';

const bots: AdminSlackBot[] = [
  {
    installId: FERN_INSTALL,
    botName: 'Fern',
    handle: 'fern',
    approver: admin.displayName,
    state: 'live',
    addedAt: ago(9 * DAY),
    viewerIsApprover: true,
  },
  {
    installId: 'sample-install-long-02',
    botName: 'Customer questions and order updates',
    handle: 'customer_questions_and_order_updates',
    approver: null,
    state: 'live',
    addedAt: ago(34 * DAY),
    viewerIsApprover: false,
  },
  {
    installId: 'sample-install-sage-03',
    botName: 'Sage',
    handle: null,
    approver: member.displayName,
    state: 'pending',
    addedAt: ago(4 * HOUR),
    viewerIsApprover: false,
  },
];

export const slackConnected: Answers = {
  'GET /admin/slack': {
    state: 'connected',
    botName: 'Larkfield',
    workspaceName: 'Larkfield',
    connectedBy: admin.displayName,
    connectedAt: ago(48 * DAY),
    leftoverApps: [],
  } satisfies SlackStatus,
  'GET /admin/slack/bots': { bots },
  'GET /admin/slack/bot-requests': {
    requests: [
      {
        requestId: 'request-stock',
        botName: 'Stock checker',
        agentName: 'Stock checker',
        teamName: 'Customer support',
        requestedBy: member.displayName,
        requestedAt: ago(DAY),
      },
    ],
    truncated: false,
    configTokenStored: true,
  } satisfies SlackBotRequestList,
};

export const slackNotSetUp: Answers = {
  'GET /admin/slack': {
    state: 'not-connected',
    defaultBotName: 'Larkfield',
    canConnect: true,
    leftoverApps: [],
  } satisfies SlackStatus,
  'GET /admin/slack/bots': { bots: [] satisfies AdminSlackBot[] },
};

/** Fern's own bot, live, set up by the person looking. */
export const fernInSlack: Answers = {
  [`GET /api/workspace/agents/${FERN}/connectors`]: {
    connectors: [],
    shared: true,
    manageable: true,
    sharedCredentials: true,
    connectorsSupported: true,
  } satisfies AgentConnectorsRead,
  [`GET /settings/slack/${FERN}`]: {
    state: 'ready',
    botName: 'Larkfield',
    workspaceName: 'Larkfield',
    canManage: true,
    bot: {
      state: 'live',
      botName: 'Fern',
      handle: 'fern',
      approver: admin.displayName,
      needsClaim: false,
      approverGone: false,
      viewerIsApprover: true,
      installId: FERN_INSTALL,
    },
    botChannels: [
      { channelId: 'channel-billing', name: 'billing' },
      { channelId: 'channel-suppliers', name: 'supplier-invoices-and-payment-questions' },
    ],
  } satisfies AgentSlackStatus,
};

/** The page learns that the token died only when a change is refused. */
export const fernTokenDead: Answers = {
  ...fernInSlack,
  [`POST /settings/slack/${FERN}/bot/rename`]: status(409, { error: 'slack-config-token' }),
};
