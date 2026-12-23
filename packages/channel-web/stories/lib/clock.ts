/**
 * Stops the calendar, so "5 min ago" reads the same every day. Import it before anything from the app. Timers still run.
 */
export const NOW = '2026-12-15T10:00:00.000Z';

/** An ISO time before (or, negative, after) the stopped clock. */
export function ago(minutes: number): string {
  return new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
}
export const HOUR = 60;
export const DAY = 24 * HOUR;

const RealDate = Date;
const stopped = RealDate.parse(NOW);

globalThis.Date = new Proxy(RealDate, {
  construct: (target, args: unknown[], newTarget) =>
    Reflect.construct(target, args.length === 0 ? [stopped] : args, newTarget) as object,
  apply: () => new RealDate(stopped).toString(),
  get: (target, key, receiver) => (key === 'now' ? () => stopped : (Reflect.get(target, key, receiver) as unknown)),
});
