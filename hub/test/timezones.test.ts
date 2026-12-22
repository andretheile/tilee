// Wall-clock times in IANA zones (timezones.ts), with the changes of daylight-saving time that a
// daily routine has to get right.

import { describe, expect, it } from 'vitest';
import { localDate, offsetAt, zonedTime } from '@tilee/rules/wall-clock';
import { canonicalTimeZone, nextDaily, nextMonthly } from '../src/timezones.ts';

const iso = (ms: number) => new Date(ms).toISOString();
const utc = (s: string) => Date.parse(s);

describe('time zones', () => {
  it('knows IANA names and nothing else', () => {
    expect(canonicalTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(canonicalTimeZone('europe/berlin')).toBe('Europe/Berlin');
    expect(canonicalTimeZone('UTC')).toBe('UTC');
    // Intl's own name for it, whichever of the two it prefers.
    expect(canonicalTimeZone('America/Argentina/Buenos_Aires')).toMatch(/^America\/(Argentina\/)?Buenos_Aires$/);
    for (const bad of ['Mars/Olympus', '', 'Europe/Berlin; DROP TABLE', '../etc', 42, null, 'x'.repeat(65)]) {
      expect(canonicalTimeZone(bad), String(bad)).toBeNull();
    }
  });

  it('turns a wall time into an instant', () => {
    expect(iso(zonedTime(2026, 11, 25, 7, 0, 'Europe/Berlin'))).toBe('2026-11-25T06:00:00.000Z');
    expect(iso(zonedTime(2026, 7, 1, 7, 0, 'Europe/Berlin'))).toBe('2026-07-01T05:00:00.000Z');
    expect(iso(zonedTime(2026, 11, 25, 7, 0, 'America/New_York'))).toBe('2026-11-25T12:00:00.000Z');
    expect(iso(zonedTime(2026, 11, 25, 7, 0, 'Asia/Kolkata'))).toBe('2026-11-25T01:30:00.000Z');
    expect(iso(zonedTime(2026, 11, 25, 23, 30, 'Pacific/Auckland'))).toBe('2026-11-25T10:30:00.000Z');
    expect(offsetAt(utc('2026-11-25T12:00:00Z'), 'Europe/Berlin')).toBe(3600_000);
  });

  it('moves a wall time that does not exist forward by the jump, and takes the first of one that comes twice', () => {
    // Europe/Berlin, 28 March 2027: 02:00 CET becomes 03:00 CEST.
    expect(iso(zonedTime(2027, 3, 28, 2, 30, 'Europe/Berlin'))).toBe('2027-03-28T01:30:00.000Z'); // 03:30 CEST
    expect(iso(zonedTime(2027, 3, 28, 3, 0, 'Europe/Berlin'))).toBe('2027-03-28T01:00:00.000Z');
    // Europe/Berlin, 31 October 2027: 03:00 CEST becomes 02:00 CET, so 02:30 comes twice.
    expect(iso(zonedTime(2027, 10, 31, 2, 30, 'Europe/Berlin'))).toBe('2027-10-31T00:30:00.000Z');
    // America/New_York, 14 March 2027: 02:00 EST becomes 03:00 EDT.
    expect(iso(zonedTime(2027, 3, 14, 2, 15, 'America/New_York'))).toBe('2027-03-14T07:15:00.000Z'); // 03:15 EDT
  });

  it('finds the next daily run, on the right days, across a change of daylight-saving time', () => {
    const berlin = 'Europe/Berlin';
    // At 07:00 local, every day: winter, then summer time.
    expect(iso(nextDaily(utc('2027-03-27T10:00:00Z'), '07:00', undefined, berlin))).toBe('2027-03-28T05:00:00.000Z');
    expect(iso(nextDaily(utc('2027-03-26T10:00:00Z'), '07:00', undefined, berlin))).toBe('2027-03-27T06:00:00.000Z');
    // Exactly at the time is not after it.
    expect(iso(nextDaily(utc('2026-11-25T06:00:00Z'), '07:00', undefined, berlin))).toBe('2026-11-26T06:00:00.000Z');
    // Weekdays: from Friday after the run to Monday.
    const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri'] as const;
    expect(iso(nextDaily(utc('2026-11-27T06:00:00Z'), '07:00', [...weekdays], berlin))).toBe('2026-11-30T06:00:00.000Z');
    expect(iso(nextDaily(utc('2026-11-28T12:00:00Z'), '07:00', ['sun'], berlin))).toBe('2026-11-29T06:00:00.000Z');
    // 02:30 on the night the clocks jump: at 03:30.
    expect(iso(nextDaily(utc('2027-03-27T12:00:00Z'), '02:30', undefined, berlin))).toBe('2027-03-28T01:30:00.000Z');
    // 02:30 on the night it comes twice: once, the first time; then the next night in winter time.
    const first = nextDaily(utc('2027-10-30T12:00:00Z'), '02:30', undefined, berlin);
    expect(iso(first)).toBe('2027-10-31T00:30:00.000Z');
    expect(iso(nextDaily(first, '02:30', undefined, berlin))).toBe('2027-11-01T01:30:00.000Z');
    expect(iso(nextDaily(first + 3600_000, '02:30', undefined, berlin))).toBe('2027-11-01T01:30:00.000Z');
    // Midnight, and a zone east of UTC whose day starts on the previous UTC day.
    expect(iso(nextDaily(utc('2026-11-25T12:00:00Z'), '00:00', undefined, 'Pacific/Auckland'))).toBe('2026-11-26T11:00:00.000Z');
  });

  it('finds the next monthly run, also over the end of a year, and only a day that every month has', () => {
    const next = (after: string, day: number, time: string, zone = 'Europe/Berlin') => new Date(nextMonthly(Date.parse(after), day, time, zone)).toISOString();
    expect(next('2026-12-22T08:59:59Z', 22, '10:00')).toBe('2026-12-22T09:00:00.000Z');
    expect(next('2026-12-22T09:00:00Z', 22, '10:00')).toBe('2027-01-22T09:00:00.000Z');
    expect(next('2027-02-28T22:59:00Z', 28, '02:30')).toBe('2027-03-28T01:30:00.000Z'); // the clocks jump from 02:00 to 03:00
    // Already the next day, and the next month, where the person is.
    expect(next('2026-12-31T16:00:00Z', 1, '09:00', 'Pacific/Auckland')).toBe('2026-12-31T20:00:00.000Z');
    for (const [day, time] of [[0, '10:00'], [29, '10:00'], [1.5, '10:00'], [1, '24:00']] as const) expect(() => next('2026-12-22T08:00:00Z', day, time)).toThrow();
  });

  it('knows the local date', () => {
    expect(localDate(utc('2026-11-25T23:30:00Z'), 'Europe/Berlin')).toBe('2026-11-26');
    expect(localDate(utc('2026-11-25T23:30:00Z'), 'America/Los_Angeles')).toBe('2026-11-25');
  });
});
