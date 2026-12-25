import type { AgentDetail, DecisionsPage } from '@/lib/workspace-api';
import { shapeSteps, stepDetail, stepSkill, type WorkspaceToolCall } from '@/lib/workspace-steps';
import type { FactMemoryPage } from '@/lib/workspace-types';
import type { SkillItem, SkillsPageData } from '@ax/skills';
import type { Answers } from '../lib/answers';
import { ago } from '../lib/clock';
import { JUNIPER, quietAgent } from './base';
import { from, own } from './skills';

interface Did {
  name: string;
  input: Record<string, string>;
  phrase?: string;
  /** Why, in the agent's words. */
  intent?: string;
  status?: WorkspaceToolCall['status'];
}
export const skill = (id: string, over: Partial<Did> = {}): Did => ({ name: 'Skill', input: { skill: id }, ...over });
export const command = (words: string, over: Partial<Did> = {}): Did => ({ name: 'Bash', input: { command: words }, ...over });
export const memory: Did = { name: 'memory_recall', input: { query: 'Harbor Dental' }, phrase: 'Searching memory' };

export const ASKED = 'Write Harbor Dental’s update for this week, and tell me which tickets can’t wait.';
export const REPLY = 'The update is ready to send: the new booking page, two fixes, and what’s coming on Tuesday. Two tickets can’t wait, both from Harbor Dental: they can’t open last week’s invoices.';

const skills: SkillItem[] = [
  own('friday-client-update', 'Friday client update', 'The week’s shipped work, in a short email.'),
  own('meeting-notes', 'Meeting notes', 'Decisions, owners and dates.'),
  from('Dana Kim', 'brand-voice', 'Brand voice', 'Short sentences, plain words.'),
  from(null, 'help-page', 'Help page', 'One question, one short answer.'),
  from('Noor Haddad', 'ticket-triage', 'Ticket triage', 'Urgent tickets first.'),
];
export const all = skills.map((s) => s.id);
/** Names nobody would make up on purpose. */
const oddNames: SkillItem[] = [
  from('נועם לוי', 'hebrew', 'השוואת הצעות מחיר', 'Hebrew.'),
  from('Alexandria Konstantinopoulos-Featherstonehaugh', 'long', 'Quarterly review for the leadership team and the whole board', 'Long.'),
  own('markup', '<b>Bold</b> [plans](https://example.com)', 'Markup.'),
];
export const odd = oddNames.map((s) => s.id);

export const chatOf = (over: Partial<AgentDetail>, list: SkillItem[] = skills): Answers => ({
  [`GET /api/workspace/agents/${JUNIPER}`]: {
    ...quietAgent(JUNIPER),
    conversationId: 'chat-update',
    thread: [{ kind: 'user', id: 'turn-1', text: ASKED }],
    ...over,
  } satisfies AgentDetail,
  'GET /api/skills': { canTeach: true, skills: list } satisfies SkillsPageData,
  'GET /api/workspace/agents/:agentId/conversations/:conversationId/decisions': { decisions: [] } satisfies DecisionsPage,
  'POST /api/workspace/agents/:agentId/memory/recall': { statements: [], degraded: [] } satisfies FactMemoryPage,
  'GET /api/chat/conversations/:conversationId/memory-events': () => streaming([]),
});

/** A finished reply, after these steps. */
export function replyAfter(did: Did[], over: Partial<AgentDetail> = {}, list = [...skills, ...oddNames]): Answers {
  const { label, steps } = shapeSteps(
    did.map(({ name, input, phrase, intent, status = 'done' }, i) => ({
      id: `call-${i}`, name, phrase, intent, status, detail: stepDetail(input), skill: stepSkill(name, input),
    })),
  )!;
  return chatOf(
    {
      thread: [
        { kind: 'user', id: 'turn-1', text: ASKED },
        { kind: 'steps', id: 'turn-2', text: '', at: ago(6), stepsLabel: label, steps },
        { kind: 'agent', id: 'turn-3', text: REPLY, at: ago(5) },
      ],
      ...over,
    },
    list,
  );
}

/** Stays open, like the app's own streams do. */
export function streaming(events: object[]): Response {
  const lines = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(lines)) }), { headers: { 'content-type': 'text/event-stream' } });
}

/** A reply that is still being written, at the last of these steps. */
export function whileDoing(...did: Did[]): Answers {
  const frames = did.flatMap(({ name, input, phrase }, i) => [
    { reqId: 'reply', seq: 2 * i + 1, kind: 'tool-use', toolCallId: `call-${i}`, toolName: name, input, activityPhrase: phrase },
    ...(i === did.length - 1 ? [] : [{ reqId: 'reply', seq: 2 * i + 2, kind: 'tool-result', toolCallId: `call-${i}`, output: 'ok' }]),
  ]);
  return { ...chatOf({ liveReqId: 'reply' }), 'GET /api/chat/stream/:reqId': () => streaming(frames) };
}
