/** The date under a memory: when it was noted, or what comes nearest to that. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryDate, memoryDateText } from '../memory-date';

// `process.env.TZ` is read live.
const savedZone = process.env.TZ;
afterAll(() => {
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
});

describe.each([
  ['west of Greenwich', 'America/Los_Angeles'],
  ['in Greenwich', 'UTC'],
  ['east of it', 'Pacific/Auckland'],
])('%s', (_where, zone) => {
  beforeAll(() => {
    process.env.TZ = zone;
  });
  /** Noon there on Thursday, December 31, 2026. */
  const noon = () => new Date(2026, 11, 31, 12);

  it('a day that has no time is that day', () => {
    expect(memoryDate('2026-12-26T00:00:00.000Z', noon())).toEqual({ day: 'Dec 26' });
    expect(memoryDate('2026-12-26T00:00:00Z', noon())).toEqual({ day: 'Dec 26' });
    expect(memoryDate('2026-12-26', noon())).toEqual({ day: 'Dec 26' });
    expect(memoryDate('2026-01-01T00:00:00.000Z', noon())).toEqual({ day: 'Jan 1' });
    expect(memoryDate('2025-12-31T00:00:00.000Z', noon())).toEqual({ day: 'Dec 31, 2025' });
  });

  it('today is one too, and tomorrow is none', () => {
    expect(memoryDate('2026-12-31T00:00:00.000Z', noon())).toEqual({ day: 'Dec 31' });
    expect(memoryDate('2027-01-01T00:00:00.000Z', noon())).toBeNull();
    expect(memoryDate('2027-02-26T00:00:00.000Z', noon())).toBeNull();
    // The last minute of the day there, when it can be tomorrow in Greenwich.
    expect(memoryDate('2027-01-01T00:00:00.000Z', new Date(2026, 11, 31, 23, 59))).toBeNull();
  });

  it('a moment is that moment', () => {
    const at = new Date(noon().getTime() - 60 * 60_000).toISOString();
    expect(memoryDate(at, noon())).toEqual({ at });
  });

  it('a moment to come is none', () => {
    expect(memoryDate(new Date(noon().getTime() + 61_000).toISOString(), noon())).toBeNull();
    // What took the place of a memory dated ahead is dated just after it.
    expect(memoryDate('2027-02-26T00:00:00.001Z', noon())).toBeNull();
  });

  it('a server clock that is a little ahead has said a moment ago', () => {
    const at = new Date(noon().getTime() + 5_000).toISOString();
    expect(memoryDate(at, noon())).toEqual({ at });
  });
});

it('what can’t be read is no date', () => {
  expect(memoryDate('soon')).toBeNull();
  expect(memoryDate('')).toBeNull();
  expect(memoryDate('2026-13-45')).toBeNull();
});

it('in words, or nothing', () => {
  expect(memoryDateText('2020-03-04T00:00:00.000Z')).toBe('Mar 4, 2020');
  expect(memoryDateText(new Date().toISOString())).toBe('just now');
  expect(memoryDateText('2999-01-01T00:00:00.000Z')).toBe('');
  expect(memoryDateText('soon')).toBe('');
});
