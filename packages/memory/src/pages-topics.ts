import type { MemoryAccess } from './access.js';

/** The topics of the Memory pages. They can't be renamed, and no other can be added. */

export type TopicId = 'goals' | 'projects' | 'customers' | 'market' | 'products' | 'operations' | 'people' | 'you';

/** `shared` is every agent whose memory more than one person can read. */
export type PagesAudience = 'own' | 'shared';

export function pagesAudience({ visibility }: Pick<MemoryAccess, 'visibility'>): PagesAudience {
  return visibility === 'team' ? 'shared' : 'own';
}

export interface Topic {
  id: TopicId;
  name: string;
  /** What belongs there, in the words the prompts give the model. */
  covers: string;
}

const TOPICS: readonly Topic[] = [
  {
    id: 'goals',
    name: 'Strategy and goals',
    covers: 'where the company or a team is heading: direction, priorities, OKRs, targets, budgets, ownership',
  },
  {
    id: 'projects',
    name: 'Projects',
    covers: 'a piece of work with an end: its status, dates, own targets, and what was decided and why',
  },
  {
    id: 'customers',
    name: 'Customers and partners',
    covers: 'who the company sells to or with: each account, its contacts, its problems, its deals',
  },
  {
    id: 'market',
    name: 'Market',
    covers: 'the world outside: competitors, their prices and claims, trends, rules and regulation',
  },
  {
    id: 'products',
    name: 'Products',
    covers: 'what the company makes or sells: how it works, versions, known limits, its own prices',
  },
  {
    id: 'operations',
    name: 'Operations',
    covers:
      'how the company runs from day to day: processes, approvals, policies, tools, suppliers, support, offices, key numbers',
  },
  {
    id: 'people',
    name: 'People',
    covers: 'colleagues: who does what, who to ask, how they like to work',
  },
  {
    id: 'you',
    name: 'About you',
    covers: "the person's own role, preferences, routines and goals, and their life outside work",
  },
];

const SHARED_TOPICS = TOPICS.filter((topic) => topic.id !== 'you');

/** In the order the page lists them. All eight for `own`; a shared agent has no `you`. */
export function topicsFor(audience: PagesAudience): readonly Topic[] {
  return audience === 'own' ? TOPICS : SHARED_TOPICS;
}
