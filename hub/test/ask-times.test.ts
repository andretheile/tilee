// When whoever has not answered a question is reminded, on their own clock, and what "until Friday"
// means (ask-times.ts): by day only, also over the change of clocks, and never once the question is over.

import { describe, expect, it } from 'vitest';
import { inDaytime, remindAt, untilOf } from '../src/ask-times.ts';

const BERLIN = 'Europe/Berlin';
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

describe('the reminder', () => {
  it('without a time comes the next day at 18:00 on the person’s clock', () => {
    expect(iso(remindAt(at('2027-01-04T09:00:00Z'), null, BERLIN))).toBe('2027-01-05T17:00:00.000Z');
    // Asked in the evening of the last day of the month, on a clock that is ahead: the next day there.
    expect(iso(remindAt(at('2027-01-31T16:00:00Z'), null, 'Asia/Tokyo'))).toBe('2027-02-02T09:00:00.000Z');
    expect(iso(remindAt(at('2027-01-04T02:00:00Z'), null, 'America/New_York'))).toBe('2027-01-04T23:00:00.000Z');
  });

  it('with a time comes halfway to it, but not sooner than three hours after the question', () => {
    expect(iso(remindAt(at('2027-01-04T09:00:00Z'), at('2027-01-06T13:00:00Z'), BERLIN))).toBe('2027-01-05T11:00:00.000Z');
    expect(iso(remindAt(at('2027-01-04T09:00:00Z'), at('2027-01-04T13:00:00Z'), BERLIN))).toBe('2027-01-04T12:00:00.000Z');
    // Less than three hours: nobody is reminded.
    expect(remindAt(at('2027-01-04T09:00:00Z'), at('2027-01-04T12:00:00Z'), BERLIN)).toBeNull();
  });

  it('never at night: it waits for eight in the morning, or is left out when the question is over by then', () => {
    // Halfway is 23:30 in Berlin.
    expect(iso(remindAt(at('2027-01-04T18:00:00Z'), at('2027-01-05T03:00:00Z') + 24 * 3600_000, BERLIN))).toBe('2027-01-05T10:30:00.000Z');
    expect(iso(remindAt(at('2027-01-04T19:00:00Z'), at('2027-01-05T10:00:00Z'), BERLIN))).toBe('2027-01-05T07:00:00.000Z');
    expect(remindAt(at('2027-01-04T19:00:00Z'), at('2027-01-05T07:00:00Z'), BERLIN)).toBeNull();
    expect(iso(inDaytime(at('2027-01-04T20:00:00Z'), BERLIN))).toBe('2027-01-05T07:00:00.000Z');
    expect(iso(inDaytime(at('2027-01-04T19:59:00Z'), BERLIN))).toBe('2027-01-04T19:59:00.000Z');
    expect(iso(inDaytime(at('2027-01-04T06:59:59Z'), BERLIN))).toBe('2027-01-04T07:00:00.000Z');
    expect(iso(inDaytime(at('2027-01-04T07:00:00Z'), BERLIN))).toBe('2027-01-04T07:00:00.000Z');
  });

  it('keeps to the clock on the wall when the clocks change in between', () => {
    // The clocks go forward in the night to 28 March 2027 and back in the one to 31 October.
    expect(iso(remindAt(at('2027-03-27T12:00:00Z'), null, BERLIN))).toBe('2027-03-28T16:00:00.000Z');
    expect(iso(inDaytime(at('2027-03-27T21:00:00Z'), BERLIN))).toBe('2027-03-28T06:00:00.000Z');
    expect(iso(remindAt(at('2027-10-30T12:00:00Z'), null, BERLIN))).toBe('2027-10-31T17:00:00.000Z');
    expect(iso(inDaytime(at('2027-10-30T20:00:00Z'), BERLIN))).toBe('2027-10-31T07:00:00.000Z');
  });
});

describe('a time as an assistant writes it', () => {
  it('is on the person’s clock, a day lasts until its end, and a time with its zone is that instant', () => {
    expect(iso(untilOf('2027-01-08', BERLIN))).toBe('2027-01-08T22:59:00.000Z');
    expect(iso(untilOf('2027-01-08T18:00', BERLIN))).toBe('2027-01-08T17:00:00.000Z');
    expect(iso(untilOf(' 2027-07-08 18:00 ', BERLIN))).toBe('2027-07-08T16:00:00.000Z');
    expect(iso(untilOf('2027-01-08T18:00:00Z', BERLIN))).toBe('2027-01-08T18:00:00.000Z');
    expect(iso(untilOf('2027-01-08T18:00:00-05:00', BERLIN))).toBe('2027-01-08T23:00:00.000Z');
    for (const none of ['Friday', '', '2027-02-30', '2027-13-01', '2027-01-08T25:00', '08.01.2027', '1 Z', '2027-01-08T18:00 and more']) expect(untilOf(none, BERLIN), none).toBeNull();
  });
});
