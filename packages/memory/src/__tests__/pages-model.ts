import type { LlmCallInput, LlmCallOutput } from '@ax/core';

import { topicsFor } from '../pages-topics.js';

/** A stand-in for the model that sorts the pages. It knows each memory by its value. */

export type Step = 'check' | 'home' | 'group' | 'topic' | 'aside' | 'write' | 'look';

/** Where a memory belongs. `page`: a topic's name, `private`, `daily` or `nowhere`. */
export interface Placed {
  page: string;
  thing?: string;
}

/** What one call asks about. */
export interface Asked {
  step: Step;
  user: string;
  /** The values of the notes in it, in their order. */
  values: string[];
  /** The names of the things in it. */
  things: string[];
}

/** Words that only this prompt has. */
const STEPS: readonly [Step, string][] = [
  ['check', 'File each note under one topic.'],
  ['home', "then the assistant's new notes"],
  ['group', 'Group them by thing'],
  ['topic', 'File each thing under one topic'],
  ['aside', 'some leftover notes that no page shows'],
  ['write', 'You write what the page says about one thing.'],
  ['look', 'You check what a memory page says'],
];

const NOTE = /^\[(\d+)\] \d{4}-\d{2}-\d{2}(?:, for \d{4}-\d{2}-\d{2})? (.*)$/;
const LISTED = new RegExp(`^\\[\\d+\\] (.+?) \\((?:${topicsFor('own').map(({ name }) => name).join('|')})\\)`);
const OPENED = /^<thing (?:n="\d+" )?name="(.*?)"/;

/** Without `about` and `relation`, so a value here has no ": " in it. */
function valueIn(line: string): string | undefined {
  const says = NOTE.exec(line)?.[2];
  return says?.slice(says.lastIndexOf(': ') + 2);
}

export function askedIn({ system, messages }: LlmCallInput): Asked {
  const step = STEPS.find(([, words]) => system?.includes(words))?.[0];
  if (step === undefined) throw new Error('no such prompt');
  const user = messages[0]!.content;
  const lines = user.split('\n');
  return {
    step,
    user,
    values: lines.flatMap((line) => valueIn(line) ?? []),
    things: lines.flatMap((line) => (NOTE.test(line) ? [] : ((LISTED.exec(line) ?? OPENED.exec(line))?.[1] ?? []))),
  };
}

/** What `sortPages` asks about to see whether the model works. */
export const HARMLESS = 'the window';

/** Not JSON, so nothing in it can be used. */
export const REFUSED = 'I can’t help with that.';

/** Both answers of the check. A private memory has a topic like any other. */
export function checkedAs(page: string): { private: string | null; topic: string } {
  return page === 'private' ? { private: 'health', topic: 'Operations' } : { private: null, topic: page };
}

function answer(asked: Asked, placed: (value: string) => Placed): unknown {
  const { step, user, values, things } = asked;
  const thingOf = (value: string): string => {
    const { thing } = placed(value);
    if (thing === undefined) throw new Error(`the table has no thing for "${value}"`);
    return thing;
  };
  switch (step) {
    case 'check':
      return { notes: values.map((value, at) => ({ n: at + 1, ...checkedAs(placed(value).page) })) };
    case 'home':
    case 'aside':
      return {
        notes: values.map((value, at) => {
          const thing = things.indexOf(placed(value).thing ?? '');
          return { n: at + 1, thing: thing === -1 ? null : thing };
        }),
      };
    case 'group':
      return {
        things: [...new Set(values.map(thingOf))].map((name) => ({
          name,
          what: 'made up',
          notes: values.flatMap((value, at) => (thingOf(value) === name ? [at + 1] : [])),
        })),
      };
    case 'topic':
      return {
        things: user
          .split('</thing>')
          .slice(0, things.length)
          .map((part, n) => ({ n, topic: placed(part.split('\n').flatMap((line) => valueIn(line) ?? [])[0]!).page })),
      };
    case 'write': {
      // A sentence for each of the newest four, which come last.
      const first = Math.max(0, values.length - 4);
      return {
        sentences: values.slice(first).map((value, at) => ({ text: `About ${value}.`, notes: [first + at + 1] })),
        left: values.slice(0, first).map((_, at) => at + 1),
        over: false,
      };
    }
    case 'look':
      return { things: things.map((_, n) => ({ n, is: 'fine' })) };
  }
}

/**
 * Answers all seven prompts from a table, which can grow. It writes "About <value>." for a
 * memory, and always has an answer for the harmless one: without that, a refused
 * memory would look like a broken model. `say` can answer something else, wait,
 * or throw.
 */
export function pagesModel(
  facts: Readonly<Record<string, Placed>>,
  say?: (asked: Asked, call: number) => string | undefined | Promise<string | undefined>,
): (input: LlmCallInput, call: number) => Promise<LlmCallOutput> {
  const placed = (value: string): Placed => {
    if (value === HARMLESS) return { page: 'Operations', thing: 'Office plant' };
    if (!Object.hasOwn(facts, value)) throw new Error(`the table has no memory "${value}"`);
    return facts[value]!;
  };
  return async (input, call) => {
    const asked = askedIn(input);
    const text = (await say?.(asked, call)) ?? JSON.stringify(answer(asked, placed));
    return { text, stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } };
  };
}
