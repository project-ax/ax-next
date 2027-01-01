import type { ExportFact } from '../export-render.js';
import { emptyPages, pageRows, shown, type PageRows, type PagesDoc, type PageThing } from '../pages-doc.js';

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
export const day = (n: number): string => new Date(T0 + n * DAY).toISOString();

/** `says` is "about | relation | value". */
export function row(id: string, on: number, says: string, more: Partial<ExportFact> = {}): ExportFact {
  const [about, relation, value] = says.split(' | ') as [string, string, string];
  return { id, about, relation, value, when: day(on), recordedAt: day(on), provenance: 'extracted', ...more };
}

export interface Now {
  forgotten?: readonly string[];
  neverRight?: readonly string[];
  /** What was replaced, by what. */
  replaced?: Readonly<Record<string, string>>;
}

/** These memories as they are now: the ones not named are in use. */
export function rowsOf(rows: readonly ExportFact[], now: Now = {}): PageRows {
  const until = day(300);
  return pageRows(
    rows.map((one) => {
      if (now.forgotten?.includes(one.id)) return { ...one, until };
      if (now.neverRight?.includes(one.id)) return { ...one, until, neverTrue: true };
      const closedBy = now.replaced?.[one.id];
      return closedBy === undefined ? one : { ...one, until, closedBy };
    }),
  );
}

export const thingOf = (part: Partial<PageThing> & { name: string }): PageThing => ({
  id: part.name.toLowerCase(),
  topic: 'customers',
  over: false,
  lost: false,
  sentences: [],
  left: [],
  unseen: [],
  told: [],
  aside: [],
  moved: [],
  ...part,
});
export const docOf = (...things: PageThing[]): PagesDoc => ({ ...emptyPages('own'), things });

export const FELLSIDE = [
  row('a', 1, 'fellside | renewal | March'),
  row('b', 2, 'fellside | renewal_month | March 2027'),
  row('c', 3, 'fellside | account | Maria runs it'),
  row('d', 4, 'fellside | office | Leeds'),
];
/** Newest first it is d, c, b, a. */
export const thing = thingOf({
  name: 'Fellside',
  sentences: [
    { text: 'Fellside renews in March.', ids: ['a', 'b'] },
    { text: 'Maria runs the account.', ids: ['c'] },
  ],
  left: ['d'],
});
export const doc = docOf(thing);
export const open = (now?: Now, more: readonly ExportFact[] = []): PageRows => rowsOf([...FELLSIDE, ...more], now);
export const show = (of: PagesDoc, rows: PageRows, at = 0) => shown(of.things[at]!, rows);
export const NOTHING = { fresh: [], aside: [], typed: [], toPart: [], toMove: [], toWrite: [] };
