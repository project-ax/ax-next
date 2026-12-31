/**
 * The answer behind the Memory pages: whether it is one, and the lines in it.
 *
 * The route asks `isMemoryPages` of what `memory:pages` answers, and the browser of what the route sends. So a field that
 * changes on one side only fails in the canary, and not on somebody's page.
 */
import type { FactMemoryStatement, MemoryPages, PageMemory } from './workspace-types.js';

/** A memory behind a line, from the pages or from a search. */
export type MemoryRow = Pick<FactMemoryStatement, 'id' | 'aboutText' | 'relation' | 'value' | 'when' | 'savedBy'>;

/** What a line is known by: the memories it stands on. A memory is on one line of the pages at most. */
export const lineKey = (memories: readonly Pick<MemoryRow, 'id'>[]): string => memories.map(({ id }) => id).join(' ');

/** Where a memory is on the pages. No thing for what the agent said itself: that is listed by topic. */
export interface MemoryPlace {
  key: string;
  topic: string;
  thing?: { id: string; name: string };
}

/** Every memory on the pages, by its id. */
export function placesIn({ topics }: MemoryPages): Map<string, MemoryPlace> {
  const places = new Map<string, MemoryPlace>();
  for (const { name: topic, things, told } of topics) {
    const put = (memories: readonly PageMemory[], thing?: { id: string; name: string }) => {
      for (const { id } of memories) places.set(id, { key: lineKey(memories), topic, ...(thing && { thing }) });
    };
    for (const { id, name, sentences, more } of things) {
      for (const { memories } of sentences) put(memories, { id, name });
      for (const one of more) put([one], { id, name });
    }
    for (const one of told) put([one]);
  }
  return places;
}

/** With more lines than this the overview has topics, and not the lines themselves. */
const SHORT = 8;
export const isShort = ({ topics }: MemoryPages): boolean =>
  topics.flatMap(({ things }) => things.flatMap(({ sentences }) => sentences)).length <= SHORT;

/**
 * Where somebody sees a line, by its key, or all of a thing, by its id: which page has it, under which heading, in which
 * fold. The same in two answers: it stays where it is when one is drawn over the other. Nothing for what is on no page.
 */
export function standsIn(pages: MemoryPages, key: string): string | undefined {
  const page = isShort(pages) ? 'short' : 'topics';
  for (const topic of pages.topics) {
    for (const { id, over, sentences, more } of topic.things) {
      const heading = `${page} ${topic.id} ${id} ${over}`;
      if (id === key || sentences.some(({ memories }) => lineKey(memories) === key)) return heading;
      if (more.some((one) => one.id === key)) return `${heading} more`;
    }
    if (topic.told.some((one) => one.id === key)) return `${page} ${topic.id} told`;
  }
  return undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isString = (v: unknown): v is string => typeof v === 'string';
const isTextOrNone = (v: unknown): boolean => v === undefined || isString(v);
/** A whole count of zero or more. */
const isCount = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;
const isListOf = (v: unknown, isOne: (one: unknown) => boolean): v is unknown[] => Array.isArray(v) && v.every(isOne);

function isPageMemory(v: unknown): v is PageMemory {
  return (
    isRecord(v) &&
    isListOf([v.id, v.aboutText, v.relation, v.value, v.when], isString) &&
    (v.savedBy === undefined || v.savedBy === 'person' || v.savedBy === 'agent')
  );
}

/**
 * Every field, before a page sees any of it: this is what a model wrote about
 * what people said. A sentence without a memory couldn't be corrected or
 * forgotten, and something forgotten without ids couldn't be brought back.
 */
export function isMemoryPages(b: unknown): b is MemoryPages {
  const isSentence = (v: unknown): boolean =>
    isRecord(v) && isTextOrNone(v.text) && isListOf(v.memories, isPageMemory) && v.memories.length > 0;
  const isThing = (v: unknown): boolean =>
    isRecord(v) &&
    isString(v.id) &&
    isString(v.name) &&
    typeof v.over === 'boolean' &&
    isListOf(v.sentences, isSentence) &&
    isListOf(v.more, isPageMemory);
  const isTopic = (v: unknown): boolean =>
    isRecord(v) && isString(v.id) && isString(v.name) && isListOf(v.things, isThing) && isListOf(v.told, isPageMemory);
  const isEmptyTopic = (v: unknown): boolean => isRecord(v) && isListOf([v.id, v.name], isString);
  const isForgotten = (v: unknown): boolean =>
    isRecord(v) &&
    isString(v.at) &&
    isListOf(v.ids, isString) &&
    v.ids.length > 0 &&
    isTextOrNone(v.thing) &&
    isTextOrNone(v.text) &&
    (v.memory === undefined || isPageMemory(v.memory));
  return (
    isRecord(b) &&
    typeof b.shared === 'boolean' &&
    typeof b.canChange === 'boolean' &&
    (b.sorting === 'idle' || b.sorting === 'working' || b.sorting === 'stopped') &&
    isCount(b.total) &&
    isCount(b.unsorted) &&
    isListOf(b.topics, isTopic) &&
    isListOf(b.emptyTopics, isEmptyTopic) &&
    isListOf(b.forgotten, isForgotten)
  );
}
