import { formatTimestamp } from '@project-ax/ui';
import { browserToday } from './task-finish-by';

/** A day, in words, or a moment for `Timestamp`. */
export type MemoryDate = { day: string } | { at: string };

/** Midnight in Greenwich, to the millisecond: somebody named a day, and no time. */
const DAY = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.0+)?Z)?$/;
/** A server's clock can be a little ahead of this one. */
const SKEW_MS = 60_000;

/**
 * The date to show with a memory, or none.
 *
 * People read it as when the memory was noted, and `when` is when it became true: for most the time of the chat, but "due
 * February 26" has that day. So a day to come isn't shown. Nor is a day moved by the time zone of whoever reads it.
 */
export function memoryDate(when: string, now = new Date()): MemoryDate | null {
  const date = new Date(when);
  if (Number.isNaN(date.getTime())) return null;
  const day = DAY.exec(when)?.[1];
  if (day === undefined) return date.getTime() > now.getTime() + SKEW_MS ? null : { at: when };
  const today = browserToday(now);
  if (day > today) return null;
  const year = day.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric';
  return { day: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year, timeZone: 'UTC' }).format(date) };
}

/** The same as text, and empty without one. */
export function memoryDateText(when: string): string {
  const date = memoryDate(when);
  if (date === null) return '';
  return 'day' in date ? date.day : (formatTimestamp(date.at) ?? '');
}
