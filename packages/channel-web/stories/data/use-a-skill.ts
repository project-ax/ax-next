import { shownText } from '@/lib/skill-line';
import type { AgentDetail, DecisionsPage } from '@/lib/workspace-api';
import type { FactMemoryPage, ThreadMessage } from '@/lib/workspace-types';
import type { SkillItem, SkillsPageData } from '@ax/skills';
import { status, type Answers, type SampleRequest } from '../lib/answers';
import { ago } from '../lib/clock';
import { JUNIPER, quietAgent } from './base';
import { from, manySkills, own, skillsAnswers } from './skills';

const CHAT = 'chat-quotes';
const earlier: ThreadMessage[] = [
  { kind: 'user', id: 'turn-1', text: 'Both quotes for the new chairs are in. Can you read them?' },
  { kind: 'agent', id: 'turn-2', text: 'I have. They’re for the same forty chairs, and Oak & Pine is 300 dollars more.', at: ago(8) },
];

/** A chat that takes what is sent as the host does: it keeps the whole message, and shows what the person typed. */
function chatting(before: ThreadMessage[]): Answers {
  const thread = [...before];
  const events = [{ text: 'Oak & Pine. It costs more, but delivery and assembly are in the price.', kind: 'text' }, { done: true }];
  return {
    [`GET /api/workspace/agents/${JUNIPER}`]: () =>
      ({ ...quietAgent(JUNIPER), conversationId: thread.length === 0 ? null : CHAT, thread: [...thread] }) satisfies AgentDetail,
    'POST /api/chat/messages': ({ body }: SampleRequest) => {
      const { text } = (body as { contentBlocks: [{ text: string }] }).contentBlocks[0];
      const shown = shownText(text);
      thread.push(
        { kind: 'user', id: 'turn-3', text: shown, ...(shown === text ? {} : { asSent: text }) },
        { kind: 'agent', id: 'turn-4', text: events[0]!.text!, at: ago(0) },
      );
      return { conversationId: CHAT, reqId: 'reply' };
    },
    'GET /api/chat/stream/:reqId': () =>
      new Response(events.map((e) => `data: ${JSON.stringify({ reqId: 'reply', ...e })}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } }),
    'GET /api/workspace/agents/:agentId/conversations/:conversationId/decisions': { decisions: [] } satisfies DecisionsPage,
    'POST /api/workspace/agents/:agentId/memory/recall': { statements: [], degraded: [] } satisfies FactMemoryPage,
    'GET /api/chat/conversations/:conversationId/memory-events': () =>
      new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } }),
  };
}

const list = (skills: SkillItem[]): Answers => ({ 'GET /api/skills': { canTeach: true, skills } satisfies SkillsPageData });

const quotes = own('compare-quotes', 'Compare quotes', 'Compare supplier quotes, side by side.');
const voice = from('Dana Kim', 'brand-voice', 'Brand voice', 'Short sentences, plain words.');
const noorsQuotes = from('Noor Haddad', 'compare-quotes', 'Compare quotes (Noor Haddad)', 'Which of two quotes to take.');

export const newChat = chatting([]);
export const chat: Answers = { ...skillsAnswers, ...chatting(earlier), ...list([quotes, own('meeting-notes', 'Meeting notes', 'Decisions, owners and dates.'), voice, noorsQuotes]) };
const reports = Array.from({ length: 9 }, (_, i) => own(`report-${i + 1}`, `Report ${i + 1}`, 'One of the reports.'));
const weeklyPlan = manySkills.findIndex((s) => s.id === 'weekly-plan');
/** A to Z, as the server sends them. */
export const manyChat: Answers = { ...chat, ...list([...manySkills.slice(0, weeklyPlan), ...reports, ...manySkills.slice(weeklyPlan)]) };
/** Names nobody would make up on purpose. Together they are wider than any phone. */
export const oddNames = [
  own('long', 'Quarterly review for the leadership team and the whole board', 'Long.'),
  own('unbroken', 'Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen', 'One word.'),
  own('quoted', 'The “short” one, in brief.', 'Quoted.'),
  from('Noam Levi', 'hebrew', 'השוואת הצעות מחיר', 'Hebrew.'),
];
export const oddChat: Answers = { ...chat, ...list(oddNames) };
export const noSkills: Answers = { ...chat, ...list([]) };
export const cantLoad: Answers = { ...chat, 'GET /api/skills': status(500) };
export const loading: Answers = { ...chat, 'GET /api/skills': () => new Response(new ReadableStream(), { headers: { 'content-type': 'application/json' } }) };

/** The list as it is while they pick, and then without these. */
export function thenWithout(answers: Answers, ...gone: string[]): Answers {
  const { skills } = answers['GET /api/skills'] as SkillsPageData;
  let asked = 0;
  return { ...answers, 'GET /api/skills': () => ({ canTeach: true, skills: asked++ === 0 ? skills : skills.filter((s) => !gone.includes(s.title)) }) };
}
