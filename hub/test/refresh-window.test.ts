// A tile's refresh window (rules/refresh-window.ts), which the hub and the runner read alike: what a
// declaration may be, and where its hours lie, also on the days the clocks change.

import { describe, expect, it } from 'vitest';
import { nextRefresh, readWindow, windowOn, windowOpen, windowsOverLimit } from '@tilee/rules/refresh-window';

const MIN = 60_000;
const at = (utc: string) => Date.parse(utc);
const iso = (ms: number) => new Date(ms).toISOString();
const BERLIN = 'Europe/Berlin';

describe('a refresh window', () => {
  it('is read from a declaration that says from, until and every, and every wrong one says what to write', () => {
    expect(readWindow({ from: '05:00', until: '10:00', every: '5m' }, 6 * 60 * MIN)).toEqual({ window: { from: '05:00', until: '10:00', every: '5m' } });
    expect(readWindow({ from: '00:00', until: '06:00', every: '15m' }, 60 * MIN)).toEqual({ window: { from: '00:00', until: '06:00', every: '15m' } });
    const problem = (raw: unknown, everyMs: number | null = 6 * 60 * MIN) => {
      const read = readWindow(raw, everyMs);
      return 'problem' in read ? read.problem : null;
    };
    expect(problem('05:00-10:00')).toContain('"refresh.window" is { "from": "05:00", "until": "10:00", "every": "5m" }');
    expect(problem({ from: '05:00', until: '10:00', every: '5m', days: ['mon'] })).toContain('remove "days"');
    expect(problem({ from: '5:00', until: '10:00', every: '5m' })).toContain('"refresh.window.from" is a time of day in 24 hours, such as "05:00"');
    expect(problem({ from: '05:00', until: '24:00', every: '5m' })).toContain('"refresh.window.until" is a time of day');
    expect(problem({ from: '22:00', until: '02:00', every: '5m' })).toContain('a window does not run past midnight');
    expect(problem({ from: '05:00', until: '05:00', every: '5m' })).toContain('later than "from"');
    expect(problem({ from: '04:00', until: '10:30', every: '5m' })).toContain('"refresh.window" is 6:30 hours long; a window is at most 6 hours');
    for (const every of ['4m', '16m', '1h', '300s', 5]) expect(problem({ from: '05:00', until: '10:00', every }), String(every)).toContain('from "5m" to "15m"');
    expect(problem({ from: '05:00', until: '10:00', every: '15m' }, 15 * MIN)).toContain('shorter than "refresh.every"');
  });

  it('lies in the account\'s time zone; on the day the clocks go forward a missing hour moves with the jump, and on the day they go back an hour that comes twice counts from its first time', () => {
    const night = { from: '05:00', until: '10:00', every: '5m' };
    expect(windowOn(at('2026-12-14T12:00:00Z'), night, BERLIN)).toEqual({ start: at('2026-12-14T04:00:00Z'), end: at('2026-12-14T09:00:00Z') });
    expect(windowOn(at('2026-07-14T12:00:00Z'), night, BERLIN)).toEqual({ start: at('2026-07-14T03:00:00Z'), end: at('2026-07-14T08:00:00Z') });
    // 29 March 2026: 02:00 becomes 03:00. A window 01:00 to 04:00 has two real hours; one wholly in
    // the missing hour moves forward by it, as a routine's time does (02:00 to 02:30 is 03:00 to 03:30).
    const spring = windowOn(at('2026-03-29T10:00:00Z'), { from: '01:00', until: '04:00', every: '5m' }, BERLIN);
    expect([iso(spring.start), iso(spring.end)]).toEqual(['2026-03-29T00:00:00.000Z', '2026-03-29T02:00:00.000Z']);
    const missing = windowOn(at('2026-03-29T10:00:00Z'), { from: '02:00', until: '02:30', every: '5m' }, BERLIN);
    expect([iso(missing.start), iso(missing.end)]).toEqual(['2026-03-29T01:00:00.000Z', '2026-03-29T01:30:00.000Z']);
    // 25 October 2026: 03:00 becomes 02:00 again. 02:00 to 03:00 is open from the first 02:00 to 03:00, two real hours.
    const autumn = windowOn(at('2026-10-25T10:00:00Z'), { from: '02:00', until: '03:00', every: '5m' }, BERLIN);
    expect([iso(autumn.start), iso(autumn.end)]).toEqual(['2026-10-25T00:00:00.000Z', '2026-10-25T02:00:00.000Z']);
  });

  it('is open in its hours until its script ended it, that day only, and sets when the script runs next', () => {
    const night = { from: '05:00', until: '10:00', every: '5m' };
    const SIX_HOURS = 6 * 60 * MIN;
    expect(windowOpen(at('2026-12-14T03:59:59Z'), night, BERLIN, null)).toBe(false);
    expect(windowOpen(at('2026-12-14T04:00:00Z'), night, BERLIN, null)).toBe(true);
    expect(windowOpen(at('2026-12-14T08:59:59Z'), night, BERLIN, null)).toBe(true);
    expect(windowOpen(at('2026-12-14T09:00:00Z'), night, BERLIN, null)).toBe(false);
    expect(windowOpen(at('2026-12-14T06:00:00Z'), night, BERLIN, at('2026-12-14T05:40:00Z'))).toBe(false);
    expect(windowOpen(at('2026-12-15T04:00:00Z'), night, BERLIN, at('2026-12-14T05:40:00Z'))).toBe(true);
    // Before the window: its opening, when that comes before the script's own interval.
    expect(iso(nextRefresh(at('2026-12-14T01:00:00Z'), SIX_HOURS, night, BERLIN, null))).toBe('2026-12-14T04:00:00.000Z');
    expect(iso(nextRefresh(at('2026-12-14T04:00:00Z'), SIX_HOURS, night, BERLIN, null))).toBe('2026-12-14T04:05:00.000Z');
    // The last run of the window; then its own interval.
    expect(iso(nextRefresh(at('2026-12-14T08:56:00Z'), SIX_HOURS, night, BERLIN, null))).toBe('2026-12-14T14:56:00.000Z');
    // Ended: its own interval, but never past tomorrow's opening.
    expect(iso(nextRefresh(at('2026-12-14T05:40:00Z'), SIX_HOURS, night, BERLIN, at('2026-12-14T05:40:00Z')))).toBe('2026-12-14T11:40:00.000Z');
    expect(iso(nextRefresh(at('2026-12-14T23:00:00Z'), SIX_HOURS, night, BERLIN, at('2026-12-14T05:40:00Z')))).toBe('2026-12-15T04:00:00.000Z');
    expect(iso(nextRefresh(at('2026-12-14T23:00:00Z'), SIX_HOURS, undefined, BERLIN, null))).toBe('2026-12-15T05:00:00.000Z');
  });

  it('leaves out, in the order of the names, the windows beyond 8 hours a day for a workspace; overlapping hours count once', () => {
    const w = (from: string, until: string) => ({ from, until, every: '5m' });
    expect(windowsOverLimit([{ name: 'b', window: w('05:00', '10:00') }, { name: 'a', window: w('06:00', '11:00') }, { name: 'c', window: w('05:00', '11:00') }])).toEqual(new Map());
    const refused = windowsOverLimit([{ name: 'night', window: w('00:00', '06:00') }, { name: 'day', window: w('12:00', '15:00') }, { name: 'mail', window: w('06:00', '08:00') }]);
    // day (3 hours), then mail (2, so 5), then night (6) would be 11.
    expect([...refused.keys()]).toEqual(['night']);
    expect(refused.get('night')).toContain('those of "day", "mail" cover 5 hours');
  });
});
