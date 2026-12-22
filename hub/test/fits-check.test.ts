// What must fit (rules/fits.ts): the form a rule may have, and the check of each of the five things it can
// ask, with the borders of days, the changes of the clocks and contents of every kind. What cannot be
// judged is never counted as fitting.

import { describe, expect, it } from 'vitest';
import { checkFit, FIT_LIST_MAX, fitRuleOf, fitTiles, type FitOutcome, type FitRule } from '@tilee/rules/fits';

const BERLIN = 'Europe/Berlin';
const NOON = Date.parse('2027-01-04T11:00:00Z');
const CARS = { say: 'Every match has four cars', each: { tile: 'football', list: 'matches', day: 'date', within: 14 }, must: { atLeast: 4, in: 'drivers' }, gap: '{title}: too few cars', gaps: '{n} matches: too few cars' };

const rule = (value: unknown): FitRule => {
  const checked = fitRuleOf(value);
  if ('error' in checked) throw new Error(checked.error);
  return checked.rule;
};
const refused = (value: unknown): string => {
  const checked = fitRuleOf(value);
  return 'error' in checked ? checked.error : 'taken';
};
const check = (value: unknown, contents: Record<string, unknown>, now = NOON, zone = BERLIN): FitOutcome => checkFit(rule(value), (tile) => (Object.hasOwn(contents, tile) ? contents[tile] : null), now, zone);
/** What does not fit, by name; or why it cannot be told. */
const gaps = (outcome: FitOutcome) => (outcome.can ? outcome.gaps.map((gap) => gap.name) : `${outcome.why} ${outcome.tile} ${outcome.name}`);
const each = (must: unknown, more: Record<string, unknown> = {}) => ({ say: 'It fits', each: { tile: 'plan', list: 'days', day: 'date', within: 14, ...more }, must, gap: '{title}: does not fit' });

describe('the form of a rule', () => {
  it('is kept as it is described, with the days it looks ahead', () => {
    expect(rule(CARS)).toEqual(CARS);
    expect(rule({ ...CARS, each: { tile: 'football', list: 'matches', day: 'date' } }).each.within).toBe(30);
    expect(rule({ ...CARS, each: { tile: 'football', list: 'matches' } }).each).toEqual({ tile: 'football', list: 'matches' });
    expect(rule(each({ filled: 'bring' })).must).toEqual({ filled: ['bring'] });
    // The other list is in the same tile unless it says which.
    expect(rule(each({ nothingIn: { list: 'away', day: 'from', until: 'to', same: { who: 'driver' } } })).must).toEqual({ nothingIn: { tile: 'plan', list: 'away', day: 'from', until: 'to', same: { who: 'driver' } } });
    expect(fitTiles(rule(each({ somethingIn: { tile: '@mira/halls', list: 'booked', day: 'on' } })))).toEqual(['plan', '@mira/halls']);
    expect(fitTiles(rule(CARS))).toEqual(['football']);
  });

  it('refuses everything else, and says what is wrong', () => {
    const ways: [unknown, RegExp][] = [
      [null, /a rule is/], [[CARS], /a rule is/], [{ ...CARS, then: 'mail' }, /not "then"/], [{ ...CARS, say: ' ' }, /say is required/], [{ ...CARS, say: 'x'.repeat(121) }, /at most 120/],
      [{ ...CARS, say: 'Every\u202ematch' }, /direction marks/], [{ ...CARS, say: 'two\nlines' }, /one line/], [{ ...CARS, gap: 'a\u200bb' }, /show nothing/],
      [{ ...CARS, each: { ...CARS.each, tile: '../x' } }, /name of a tile/], [{ ...CARS, each: { ...CARS.each, tile: undefined } }, /name of a tile/],
      [{ ...CARS, each: { ...CARS.each, list: '__proto__' } }, /each\.list/], [{ ...CARS, each: { ...CARS.each, list: 'constructor' } }, /may not be "constructor"/], [{ ...CARS, each: { ...CARS.each, day: 'a.b' } }, /each\.day/],
      [{ ...CARS, each: { ...CARS.each, day: 'x'.repeat(41) } }, /at most 40/], [{ ...CARS, each: { ...CARS.each, within: 1.5 } }, /whole number/], [{ ...CARS, each: { ...CARS.each, within: 400 } }, /0 to 366/],
      [{ ...CARS, each: { tile: 'football', list: 'matches', within: 3 } }, /needs each\.day/], [{ ...CARS, each: { ...CARS.each, until: 'a', before: 'b' } }, /either "until"/], [{ ...CARS, each: { tile: 'football', list: 'matches', until: 'b' } }, /day is missing/],
      [{ ...CARS, each: { ...CARS.each, where: { a: 1, b: 2 } } }, /exactly one field/], [{ ...CARS, each: { ...CARS.each, where: { a: { b: 1 } } } }, /a field and its value/], [{ ...CARS, each: { ...CARS.each, where: { a: 'x\u202e' } } }, /a field and its value/],
      [{ ...CARS, each: { ...CARS.each, where: JSON.parse('{"__proto__": 1}') } }, /may not|must be a name/],
      [{ ...CARS, must: {} }, /exactly one of/], [{ ...CARS, must: { filled: 'a', atLeast: 1, in: 'b' } }, /exactly one of/], [{ ...CARS, must: { atLeast: 0, in: 'b' } }, /above 0/], [{ ...CARS, must: { atLeast: '4', in: 'b' } }, /above 0/],
      [{ ...CARS, must: { atLeast: 4 } }, /must\.in/], [{ ...CARS, must: { filled: ['a', 'b', 'c', 'd'] } }, /1 to 3/], [{ ...CARS, must: { filled: [] } }, /1 to 3/], [{ ...CARS, must: { filled: 'a', or: 'b' } }, /not "or"/],
      [{ ...CARS, must: { date: 'a', notAfter: 'a' } }, /two fields/], [{ ...CARS, must: { date: 'a' } }, /notAfter/],
      [{ ...CARS, must: { nothingIn: { list: 'away' } } }, /needs "same", "day" or both/], [{ ...CARS, must: { nothingIn: 'away' } }, /names the other list/], [{ ...CARS, must: { nothingIn: { list: 'away', same: { who: 'a.b' } } } }, /same/],
      [{ ...CARS, must: { nothingIn: { list: 'away', same: { who: 'driver', what: 'x' } } } }, /exactly one field/], [{ ...CARS, each: { tile: 'football', list: 'matches' }, must: { somethingIn: { list: 'halls', day: 'on' } } }, /needs each\.day/],
      [{ ...CARS, gap: '{__proto__} x' }, /must name a field/], [{ ...CARS, gap: '{} x' }, /must name a field/], [{ ...CARS, gaps: 'too few' }, /with \{n\}/], [{ ...CARS, gaps: '{n} of {title}' }, /no other place/],
    ];
    for (const [value, message] of ways) expect(refused(value), JSON.stringify(value)).toMatch(message);
  });
});

describe('which entries it looks at', () => {
  const day = (date: unknown, title = String(date)) => ({ title, date, drivers: [] });
  it('from today to the last day ahead, by the person’s calendar', () => {
    const matches = ['2027-01-03', '2027-01-04', '2027-01-18', '2027-01-19'].map((date) => day(date));
    expect(check(CARS, { football: { matches } })).toMatchObject({ can: true, looked: 2, count: 2, unread: 0, gaps: [{ name: '2027-01-04', day: '2027-01-04', text: '2027-01-04: too few cars' }, { name: '2027-01-18', day: '2027-01-18' }] });
    // At 23:30 in Berlin it is still the 4th, half an hour later the 5th; in New York it is the 4th for six hours more.
    const late = Date.parse('2027-01-04T22:59:00Z');
    expect(gaps(check(CARS, { football: { matches } }, late))).toEqual(['2027-01-04', '2027-01-18']);
    expect(gaps(check(CARS, { football: { matches } }, late + 60_000))).toEqual(['2027-01-18', '2027-01-19']);
    expect(gaps(check(CARS, { football: { matches } }, late + 60_000, 'America/New_York'))).toEqual(['2027-01-04', '2027-01-18']);
  });

  it('reads days, times with and without a zone, and milliseconds; the rest is left out and counted', () => {
    const dates = ['2027-01-04', '2027-01-04T18:30', '2027-01-04 18:30:00', '2027-01-04T23:30:00Z', '2027-01-04T23:30:00+01:00', Date.parse('2027-01-05T10:00:00Z')];
    const odd = ['9 January', '04.01.2027', '2027-02-30', '2027-01-04T25:00', '', null, undefined, 20270104, true, { day: 4 }, ['2027-01-04']];
    const outcome = check({ ...CARS, each: { ...CARS.each, within: 0 } }, { football: { matches: [...dates, ...odd].map((date, i) => ({ ...day(date), title: `m${i}` })) } });
    // 23:30 UTC is the 5th in Berlin.
    expect(gaps(outcome)).toEqual(['m0', 'm1', 'm2', 'm4']);
    expect(outcome).toMatchObject({ looked: 4, unread: odd.length });
  });

  it('on the days the clocks change', () => {
    const at = (time: string) => ({ title: time, date: time, drivers: [] });
    const spring = { ...CARS, each: { ...CARS.each, within: 0 } };
    // 28 March 2027: 02:30 does not exist, and the day has 23 hours; 31 October has 25.
    const march = ['2027-03-27T22:59:00Z', '2027-03-27T23:00:00Z', '2027-03-28T02:30', '2027-03-28T21:59:00Z', '2027-03-28T22:00:00Z'].map(at);
    expect(gaps(check(spring, { football: { matches: march } }, Date.parse('2027-03-28T10:00:00Z')))).toEqual(march.slice(1, 4).map((one) => one.title));
    const october = ['2027-10-30T21:59:00Z', '2027-10-30T22:00:00Z', '2027-10-31T02:30', '2027-10-31T22:59:00Z', '2027-10-31T23:00:00Z'].map(at);
    expect(gaps(check(spring, { football: { matches: october } }, Date.parse('2027-10-31T10:00:00Z')))).toEqual(october.slice(1, 4).map((one) => one.title));
    // The last day ahead is counted in days, not in hours.
    const week = { ...CARS, each: { ...CARS.each, within: 1 } };
    expect(gaps(check(week, { football: { matches: [day('2027-03-28'), day('2027-03-29')] } }, Date.parse('2027-03-27T22:30:00Z')))).toEqual(['2027-03-28']);
  });

  it('one that began earlier and goes on counts from today, one that ended does not', () => {
    const stays = { say: 'x', each: { tile: 'plan', list: 'days', day: 'from', until: 'to', within: 3 }, must: { filled: 'who' }, gap: '{title}' };
    const days = [{ title: 'on', from: '2027-01-01', to: '2027-01-04' }, { title: 'over', from: '2027-01-01', to: '2027-01-03' }, { title: 'backwards', from: '2027-01-05', to: '2027-01-02' }, { title: 'one', from: '2027-01-07', to: null, who: '' }];
    const outcome = check(stays, { plan: { days } });
    expect(outcome).toMatchObject({ looked: 2, unread: 1, gaps: [{ name: 'on', day: '2027-01-04' }, { name: 'one', day: '2027-01-07' }] });
    // As calendars write it: the end is the first day that is over.
    expect(gaps(check({ ...stays, each: { tile: 'plan', list: 'days', day: 'from', before: 'to', within: 3 } }, { plan: { days } }))).toEqual(['one']);
  });

  it('only those whose field has the value; a missing one counts as false', () => {
    const matches = [{ title: 'a', home: true }, { title: 'b', home: false }, { title: 'c' }, { title: 'd', home: 'Yes' }, { title: 'e', home: ' yes ' }, { title: 'f', home: 7 }, { title: 'g', home: '7' }].map((one) => ({ ...one, date: '2027-01-05' }));
    const by = (value: unknown) => gaps(check({ ...CARS, must: { filled: 'title' }, each: { ...CARS.each, where: { home: value } }, gap: 'x' }, { football: { matches: matches.map(({ title, ...one }) => ({ ...one, name: title, title: '' })) } }));
    expect([by(true), by(false), by(null), by('yes'), by(7), by('')]).toEqual([['a'], ['b', 'c'], ['c'], ['d', 'e'], ['f', 'g'], ['c']]);
  });

  it('all of them without a day', () => {
    const outcome = check({ say: 'x', each: { tile: 'football', list: 'matches' }, must: { filled: 'hall' }, gap: 'No hall' }, { football: { matches: [{ id: 1, hall: 'A' }, { id: 2, hall: '' }, { id: 3 }] } });
    expect(outcome).toMatchObject({ looked: 3, count: 2, keys: ['#2 ', '#3 '], gaps: [{ day: null, text: 'No hall' }, { day: null }] });
  });
});

describe('the five things', () => {
  const on = (more: Record<string, unknown>, title: string) => ({ title, date: '2027-01-05', ...more });

  it('a field is filled in', () => {
    const values: [string, unknown][] = [['text', 'Kim'], ['zero', 0], ['list', ['Kim']], ['yes', true], ['blank', '  '], ['none', null], ['no', false], ['empty', []], ['bare', {}]];
    expect(gaps(check(each({ filled: 'who' }), { plan: { days: values.map(([title, who]) => on({ who }, title)) } }))).toEqual(['blank', 'none', 'no', 'empty', 'bare']);
    // Several: each of them.
    expect(gaps(check(each({ filled: ['bring', 'collect'] }), { plan: { days: [on({ bring: 'kim', collect: 'alex' }, 'a'), on({ bring: 'kim' }, 'b'), on({ collect: 'kim', bring: null }, 'c')] } }))).toEqual(['b', 'c']);
  });

  it('a list or a number is at least so much', () => {
    const values: [string, unknown][] = [['four', ['a', 'b', 'c', 'd']], ['three', ['a', 'b', 'c']], ['holes', ['a', 'b', '', null, 'c']], ['4', 4], ['3.9', 3.9], ['text', '4'], ['comma', '3,5'], ['none', undefined], ['words', 'Kim, Alex'], ['yes', true]];
    const outcome = check(CARS, { football: { matches: values.map(([title, drivers]) => on({ drivers }, title)) } });
    expect(gaps(outcome)).toEqual(['three', 'holes', '3.9', 'comma', 'none']);
    // Words cannot be counted: neither enough nor too few.
    expect(outcome).toMatchObject({ looked: 8, unread: 2 });
  });

  describe('another list has nothing for it', () => {
    const away = each({ nothingIn: { tile: 'away', list: 'times', day: 'from', until: 'to', same: { who: 'driver' } } });
    const run = (days: unknown[], times: unknown[], value: unknown = away) => check(value, { plan: { days }, away: { times } });

    it('for the same person on the days it takes, the first and the last included', () => {
      const days = ['2027-01-05', '2027-01-06', '2027-01-08', '2027-01-09'].map((date) => ({ title: date, date, driver: 'kim' }));
      const times = [{ who: 'kim', from: '2027-01-06', to: '2027-01-08' }, { who: 'alex', from: '2027-01-05', to: '2027-01-20' }];
      expect(gaps(run(days, times))).toEqual(['2027-01-06', '2027-01-08']);
      expect(gaps(run(days, times, each({ nothingIn: { tile: 'away', list: 'times', day: 'from', before: 'to', same: { who: 'driver' } } })))).toEqual(['2027-01-06']);
      expect(gaps(run(days, []))).toEqual([]);
    });

    it('ids as numbers and as texts, names in any case, one of several, and things with an id', () => {
      const days = [7, '7', ['alex', 7], { id: 7, name: 'Kim' }, 'ALEX ', null, '8'].map((driver, i) => on({ driver }, `d${i}`));
      expect(gaps(run(days, [{ who: '7', from: '2027-01-05', to: null }]))).toEqual(['d0', 'd1', 'd2', 'd3']);
      expect(gaps(run(days, [{ who: ['alex', 'sam'], from: '2027-01-05', to: null }]))).toEqual(['d2', 'd4']);
    });

    it('by the time where both say from when to when, else by the day', () => {
      const shift = (from: string, to: string | null) => ({ title: from, date: from, end: to, driver: 'kim' });
      const value = each({ nothingIn: { tile: 'away', list: 'times', day: 'from', until: 'to', same: { who: 'driver' } } }, { until: 'end' });
      const days = [shift('2027-01-05T08:00', '2027-01-05T12:00'), shift('2027-01-05T12:00', '2027-01-05T14:00'), shift('2027-01-05T15:00', null), shift('2027-01-05T22:00', '2027-01-06T00:00')];
      expect(gaps(run(days, [{ who: 'kim', from: '2027-01-05T12:00', to: '2027-01-05T13:00' }], value))).toEqual(['2027-01-05T12:00', '2027-01-05T15:00']);
      // A whole day is away for all of it; what ends at midnight does not reach the next.
      expect(gaps(run(days, [{ who: 'kim', from: '2027-01-05', to: '2027-01-05' }], value))).toHaveLength(4);
      expect(gaps(run(days, [{ who: 'kim', from: '2027-01-06', to: '2027-01-06' }], value))).toEqual([]);
      // 13:30 in Berlin, said in UTC.
      expect(gaps(run(days, [{ who: 'kim', from: '2027-01-05T12:30:00Z', to: '2027-01-05T12:45:00Z' }], value))).toEqual(['2027-01-05T12:00', '2027-01-05T15:00']);
    });

    it('over the night the clocks go back, by the real time', () => {
      const value = { ...each({ nothingIn: { tile: 'away', list: 'times', day: 'from', until: 'to', same: { who: 'driver' } } }, { until: 'end' }) };
      const night = { title: 'night', date: '2027-10-31T00:30:00Z', end: '2027-10-31T01:15:00Z', driver: 'kim' };
      const now = Date.parse('2027-10-30T10:00:00Z');
      const at = (from: string, to: string) => gaps(check(value, { plan: { days: [night] }, away: { times: [{ who: 'kim', from, to }] } }, now));
      expect(at('2027-10-31T01:15:00Z', '2027-10-31T02:00:00Z')).toEqual([]);
      expect(at('2027-10-31T01:10:00Z', '2027-10-31T02:00:00Z')).toEqual(['night']);
    });

    it('in the same list: nobody twice at one time, and an entry is never in its own way', () => {
      const twice = each({ nothingIn: { list: 'days', day: 'date', same: { driver: 'driver' } } });
      const days = [on({ driver: 'kim' }, 'a'), on({ driver: 'kim' }, 'b'), on({ driver: 'alex' }, 'c'), { title: 'd', date: '2027-01-06', driver: 'kim' }, { title: 'e', driver: 'kim' }];
      expect(check(twice, { plan: { days } })).toMatchObject({ looked: 4, unread: 1, gaps: [{ name: 'a' }, { name: 'b' }] });
      expect(gaps(check(each({ nothingIn: { list: 'days', same: { driver: 'driver' } } }), { plan: { days: days.slice(1, 3) } }))).toEqual([]);
    });

    it('says when the two never name the same one, and counts what it could not read there', () => {
      const days = [on({ driver: 'kim' }, 'a')];
      expect(run(days, [{ who: 'Kim Berger', from: '2027-01-05', to: null }])).toMatchObject({ can: true, count: 0, alone: true });
      expect(run(days, [{ who: 'kim', from: '2027-02-05', to: null }])).not.toHaveProperty('alone');
      expect(run([on({ driver: '' }, 'a')], [{ who: 'kim', from: '2027-01-05', to: null }])).not.toHaveProperty('alone');
      expect(run(days, [{ who: 'kim', from: 'next week', to: null }, { who: 'kim', from: '2027-02-05', to: null }, 'x'])).toMatchObject({ count: 0, unread: 2 });
      // Away, but nobody says who: left out and counted. For nobody on purpose is no fault.
      expect(run(days, [{ from: '2027-01-05', to: null }, { who: null, from: '2027-01-05', to: null }, { who: 'kim', from: '2027-02-05', to: null }])).toMatchObject({ count: 0, unread: 1 });
    });
  });

  it('another list has something for it, for each it names', () => {
    const value = each({ somethingIn: { tile: 'halls', list: 'booked', day: 'on', same: { team: 'teams' } } });
    const days = [on({ teams: 'u9' }, 'has'), on({ teams: ['u9', 'u11'] }, 'half'), on({ teams: null }, 'nobody'), { title: 'other day', date: '2027-01-06', teams: 'u9' }];
    expect(gaps(check(value, { plan: { days }, halls: { booked: [{ on: '2027-01-05', team: 'U9' }] } }))).toEqual(['half', 'nobody', 'other day']);
    expect(gaps(check(value, { plan: { days }, halls: { booked: [] } }))).toHaveLength(4);
    // By the day alone, and by the name alone.
    expect(gaps(check(each({ somethingIn: { tile: 'halls', list: 'booked', day: 'on' } }), { plan: { days }, halls: { booked: [{ on: '2027-01-05' }] } }))).toEqual(['other day']);
    expect(gaps(check(each({ somethingIn: { tile: 'halls', list: 'booked', same: { team: 'teams' } } }), { plan: { days }, halls: { booked: [{ team: 'u9' }] } }))).toEqual(['half', 'nobody']);
  });

  it('one date is not after another: the same day fits, two times are held against each other', () => {
    const value = each({ date: 'arrives', notAfter: 'date' });
    const parts = [['2027-01-05', '2027-01-05'], ['2027-01-06', '2027-01-05'], ['2027-01-05T10:00', '2027-01-05T09:00'], ['2027-01-05T10:00', '2027-01-05'], ['', '2027-01-05'], ['soon', '2027-01-05']];
    const outcome = check(value, { plan: { days: parts.map(([arrives, date], i) => ({ title: `p${i}`, arrives, date })) } });
    expect(gaps(outcome)).toEqual(['p1', 'p2']);
    expect(outcome).toMatchObject({ looked: 4, unread: 2 });
  });
});

describe('each of these days has an entry', () => {
  // 4 January 2027 is a Monday.
  const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
  const daily = (more: Record<string, unknown> = {}, must: unknown = { filled: 'collect' }) => ({ say: 'Somebody collects', each: { tile: 'kita', list: 'days', day: 'date', within: 7, every: WEEKDAYS, ...more }, must, gap: 'Nobody collects' });
  const on = (date: unknown, collect: unknown = 'kim', more: Record<string, unknown> = {}) => ({ date, collect, ...more });
  const run = (days: unknown[], value: unknown = daily(), more: Record<string, unknown> = {}, now = NOON) => check(value, { kita: { days, ...more } }, now);
  /** The days that do not fit; those without an entry with a minus. */
  const open = (outcome: FitOutcome) => (outcome.can ? outcome.gaps.map((gap) => `${gap.missing ? '-' : ''}${gap.day!.slice(5)}`) : `${outcome.why} ${outcome.tile} ${outcome.name}`);
  const FULL = ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-11'].map((date) => on(date));

  it('has one form, whatever way it is said', () => {
    expect(rule(daily({ every: ['fri', 'mon', 'fri'] })).each.every).toEqual(['mon', 'fri']);
    expect(rule(daily({ every: 'day' })).each.every).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    const full = rule(daily({ except: { list: 'closed', day: 'from', until: 'to', where: { kind: 'holiday' } } }));
    expect(full.each.except).toEqual({ tile: 'kita', list: 'closed', day: 'from', until: 'to', where: { kind: 'holiday' } });
    expect(rule(full)).toEqual(full);
    expect(fitTiles(rule(daily({ except: { tile: 'holidays', list: 'days', day: 'on' } }, { nothingIn: { tile: 'away', list: 'times', day: 'from' } })))).toEqual(['kita', 'away', 'holidays']);
    const ways: [Record<string, unknown>, RegExp][] = [
      [{ every: [] }, /"day" or a list of weekdays: "mon"/], [{ every: 'monday' }, /"day" or a list/], [{ every: ['mon', 'Tue'] }, /"day" or a list/], [{ every: 5 }, /"day" or a list/], [{ every: null }, /"day" or a list/],
      [{ day: undefined, within: undefined }, /every needs each\.day/], [{ within: undefined }, /needs each\.within/], [{ every: undefined, except: { list: 'closed', day: 'date' } }, /needs each\.every/],
      [{ except: 'closed' }, /names entries/], [{ except: { list: 'closed' } }, /except\.day is missing/], [{ except: { list: 'closed', day: 'date', within: 3 } }, /not "within"/], [{ except: { list: '__proto__', day: 'date' } }, /each\.except\.list/],
      [{ except: { list: 'closed', day: 'date', except: {} } }, /not "except"/],
    ];
    for (const [more, message] of ways) expect(refused(daily(more)), JSON.stringify(more)).toMatch(message);
    expect(refused({ ...daily(), gap: '{title}: nobody collects' })).toMatch(/no fields in braces/);
  });

  it('a day without one does not fit, nor does one whose entry does not; other days are not asked', () => {
    expect(run(FULL)).toMatchObject({ can: true, looked: 6, count: 0, days: { asked: 6, missing: 0, left: 0 } });
    // Friday is not there, Tuesday is empty; nobody asks about Saturday, yesterday or the day after the last.
    const outcome = run([on('2027-01-03', ''), on('2027-01-04'), on('2027-01-05', ' '), on('2027-01-06'), on('2027-01-07'), on('2027-01-09', ''), on('2027-01-11'), on('2027-01-12', '')]);
    expect(open(outcome)).toEqual(['01-05', '-01-08']);
    expect(outcome).toMatchObject({ looked: 6, count: 2, days: { asked: 6, missing: 1, left: 0 }, gaps: [{ text: 'Nobody collects' }, { name: '', text: 'Nobody collects', missing: true }] });
    // Nothing entered at all is every day without one, and never "nothing to look at".
    expect(run([])).toMatchObject({ looked: 6, count: 6, days: { asked: 6, missing: 6 } });
    expect(open(run([], daily({ within: 1, every: 'day' })))).toEqual(['-01-04', '-01-05']);
    expect(run([], daily({ within: 0, every: ['tue'] }))).toMatchObject({ looked: 0, count: 0, days: { asked: 0, missing: 0 } });
    // A rule without `every` has none of it.
    expect(check(CARS, { football: { matches: [] } })).not.toHaveProperty('days');
  });

  it('only entries `where` keeps count for a day, and one that lasts counts for each of its days', () => {
    const way = (date: string, kind: string, who = 'kim') => ({ date, kind, who });
    const ways = [way('2027-01-04', 'bring'), way('2027-01-04', 'collect'), way('2027-01-05', 'bring'), way('2027-01-06', 'collect', '')];
    expect(open(run(ways, daily({ within: 2, where: { kind: 'collect' } }, { filled: 'who' })))).toEqual(['-01-05', '01-06']);
    // From Sunday to Wednesday, and one that began long ago and ends today.
    const lasts = daily({ until: 'to', within: 4 });
    expect(open(run([on('2027-01-03', 'kim', { to: '2027-01-06' })], lasts))).toEqual(['-01-07', '-01-08']);
    expect(open(run([on('2026-01-03', '', { to: '2027-01-05' }), on('2027-01-07', 'kim', { to: '2028-01-01' })], lasts))).toEqual(['01-04', '-01-06']);
    // Begins on a day nobody asks about: it is named by the first that is.
    expect(open(run([on('2027-01-09', '', { to: '2027-01-12' })], daily({ until: 'to', every: ['mon'], within: 10 })))).toEqual(['-01-04', '01-11']);
  });

  it('an entry whose day cannot be read has none; one whose value cannot be read is there', () => {
    const outcome = run([...FULL.slice(1), on('Monday')]);
    expect(open(outcome)).toEqual(['-01-04']);
    expect(outcome).toMatchObject({ unread: 1 });
    const cars = run([{ date: '2027-01-04', cars: 'some' }], daily({ within: 0 }, { atLeast: 2, in: 'cars' }));
    expect(cars).toMatchObject({ count: 0, unread: 1, days: { asked: 1, missing: 0 } });
  });

  it('days that are left out are asked for nothing: no entry, and nothing in one', () => {
    const closed = daily({ except: { list: 'closed', day: 'from', until: 'to' } });
    const days = [on('2027-01-04'), on('2027-01-05', ''), on('2027-01-06')];
    // From Saturday to Tuesday, and Friday; the weekend is none of the days, and none is counted twice.
    const outcome = run(days, closed, { closed: [{ from: '2027-01-02', to: '2027-01-05' }, { from: '2027-01-05', to: null }, { from: '2027-01-08', to: '2027-01-10' }] });
    expect(open(outcome)).toEqual(['-01-07', '-01-11']);
    expect(outcome).toMatchObject({ looked: 3, days: { asked: 3, missing: 2, left: 3 } });
    expect(run([], closed, { closed: [{ from: '2020-01-01', to: '2030-01-01' }] })).toMatchObject({ looked: 0, count: 0, days: { asked: 0, left: 6 } });
    // One that cannot be read leaves out nothing, and is counted.
    expect(run(FULL.slice(1), closed, { closed: [{ from: 'Christmas', to: null }, { from: '2027-02-01', to: null }, 'x'] })).toMatchObject({ count: 1, unread: 2, days: { left: 0 } });
    // The list itself has to be there; empty it leaves out nothing.
    expect(open(run(FULL, closed))).toBe('list kita closed');
    expect(open(run(FULL, closed, { closed: [{ day: '2027-01-04' }] }))).toBe('field kita from');
    expect(run(FULL, closed, { closed: [] })).toMatchObject({ count: 0, days: { asked: 6, left: 0 } });
  });

  it('the same list can say which days are left out, also while it says so of none', () => {
    const marked = daily({ except: { list: 'days', day: 'date', where: { closed: true } } });
    expect(open(run([...FULL.slice(2), on('2027-01-05', '', { closed: true })], marked))).toEqual(['-01-04']);
    // No entry has the mark at the moment: no day is left out, and the rule can still be checked.
    expect(open(run(FULL.slice(1), marked))).toEqual(['-01-04']);
    // What cannot be read there counts once.
    expect(run([...FULL, on('soon', '', { closed: true })], marked)).toMatchObject({ unread: 1 });
  });

  it('in the person’s calendar, also where the clocks change', () => {
    const late = Date.parse('2027-01-04T22:59:00Z');
    const today = daily({ within: 0, every: 'day' });
    expect([open(run([], today, {}, late)), open(run([], today, {}, late + 60_000))]).toEqual([['-01-04'], ['-01-05']]);
    // The Sundays of 28 March and 31 October 2027, and what is entered at 23:30 on them.
    for (const [now, time, days] of [['2027-03-27T11:00:00Z', '2027-03-28T21:30:00Z', ['-03-27', '-03-29']], ['2027-10-30T10:00:00Z', '2027-10-31T22:30:00Z', ['-10-30', '-11-01']]] as const) {
      expect(open(run([on(time)], daily({ within: 2, every: 'day' }), {}, Date.parse(now)))).toEqual(days);
    }
  });

  it('a day keeps its key whether it has no entry or one that does not fit, and has one for each', () => {
    const keys = (days: unknown[], value = daily({ within: 1 })) => {
      const outcome = run(days, value);
      return outcome.can && outcome.keys;
    };
    expect(keys([on('2027-01-04')])).toEqual(['2027-01-05']);
    expect(keys([on('2027-01-04'), on('2027-01-05', '', { id: 7, title: 'x' })])).toEqual(['2027-01-05']);
    expect(keys([on('2027-01-04'), on('2027-01-05', ''), on('2027-01-05', '')])).toEqual(['2027-01-05', '2027-01-05 2']);
    // One that began earlier has the same tomorrow.
    expect(keys([on('2026-12-30', '', { to: '2027-01-08' })], daily({ within: 1, until: 'to' }))).toEqual(['2026-12-30']);
  });

  it('is quick with a year of days, a full list and a full list of days left out', () => {
    const day = (i: number) => new Date(Date.parse('2027-01-04T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10);
    const days = Array.from({ length: FIT_LIST_MAX }, () => on(day(0), 'kim', { to: day(365) }));
    const closed = Array.from({ length: FIT_LIST_MAX }, () => ({ from: day(0), to: day(364) }));
    const value = daily({ within: 366, every: 'day', until: 'to', except: { list: 'closed', day: 'from', until: 'to' } });
    const began = performance.now();
    expect(run(days, value, { closed })).toMatchObject({ looked: FIT_LIST_MAX + 1, count: 1, days: { asked: 2, missing: 1, left: 365 } });
    expect(performance.now() - began).toBeLessThan(500);
  });
});

describe('what it cannot check it says', () => {
  const matches = [{ title: 'a', date: '2027-01-05', drivers: ['x'] }];
  it('a list, a field or a date that is not there', () => {
    expect(gaps(check(CARS, {}))).toBe('list football matches');
    for (const football of [null, [], 'text', { games: matches }, { matches: { a: 1 } }, { matches: ['a', 'b'] }]) expect(gaps(check(CARS, { football })), JSON.stringify(football)).toBe('list football matches');
    expect(gaps(check(CARS, { football: { matches: [{ date: '2027-01-05', cars: [] }] } }))).toBe('field football drivers');
    expect(gaps(check(CARS, { football: { matches: [{ day: '2027-01-05', drivers: [] }] } }))).toBe('field football date');
    expect(gaps(check(CARS, { football: { matches: [{ date: '5 January', drivers: [] }] } }))).toBe('date football date');
    // Nothing entered is no fault, and one entry that has the field is enough.
    expect(check(CARS, { football: { matches: [] } })).toMatchObject({ can: true, looked: 0, count: 0 });
    expect(gaps(check(CARS, { football: { matches: [...matches, { title: 'b', date: '2027-01-05' }] } }))).toEqual(['a', 'b']);
    expect(check(CARS, { football: { matches: [{ date: '', drivers: [] }] } })).toMatchObject({ can: true, looked: 0, unread: 1 });
  });

  it('in the other list too, and the field `where` asks for', () => {
    const value = each({ nothingIn: { tile: 'away', list: 'times', day: 'from', until: 'to', same: { who: 'driver' }, where: { kind: 'holiday' } } });
    const plan = { days: [{ title: 'a', date: '2027-01-05', driver: 'kim' }] };
    const time = { who: 'kim', from: '2027-01-05', to: null, kind: 'holiday' };
    expect(gaps(check(value, { plan, away: { times: [time] } }))).toEqual(['a']);
    expect(gaps(check(value, { plan }))).toBe('list away times');
    for (const field of ['who', 'from', 'to', 'kind']) expect(gaps(check(value, { plan, away: { times: [{ ...time, [field]: undefined, x: 1 }].map((one) => JSON.parse(JSON.stringify(one))) } }))).toBe(`field away ${field}`);
    expect(gaps(check(value, { plan, away: { times: [{ ...time, from: 'Monday' }] } }))).toBe('date away from');
    // Nothing is ticked yet: that is no missing field.
    expect(gaps(check({ ...CARS, each: { ...CARS.each, where: { done: false } } }, { football: { matches } }))).toEqual(['a']);
    expect(gaps(check({ ...CARS, each: { ...CARS.each, where: { done: true } } }, { football: { matches } }))).toBe('field football done');
  });

  it('a list that is too long', () => {
    const many = (n: number) => ({ football: { matches: Array.from({ length: n }, (_, i) => ({ id: i, date: '2027-01-05', drivers: [] })) } });
    expect(gaps(check(CARS, many(FIT_LIST_MAX + 1)))).toBe('long football matches');
    const full = check(CARS, many(FIT_LIST_MAX));
    expect(full).toMatchObject({ looked: FIT_LIST_MAX, count: FIT_LIST_MAX });
    expect(full.can && [full.gaps.length, new Set(full.keys).size]).toEqual([50, FIT_LIST_MAX]);
  });

  it('reads nothing an object inherits', () => {
    const inherits = Object.create({ matches }) as object;
    expect(gaps(check(CARS, { football: inherits }))).toBe('list football matches');
    const hostile = JSON.parse('{"matches":[{"__proto__":{"drivers":[1,2,3,4],"title":"x"},"date":"2027-01-05"},{"drivers":[],"date":"2027-01-05","title":"b"}]}') as unknown;
    expect(gaps(check(CARS, { football: hostile }))).toEqual(['', 'b']);
  });
});

describe('the line for an entry', () => {
  it('has the fields it names, cut to one short line of plain text', () => {
    const text = (gap: string, item: Record<string, unknown>) => {
      const outcome = check({ ...CARS, gap }, { football: { matches: [{ date: '2027-01-05', drivers: [], ...item }] } });
      return outcome.can ? outcome.gaps[0]!.text : null;
    };
    expect(text('{title}: too few cars', { title: 'Training' })).toBe('Training: too few cars');
    expect(text('{title}: too few cars', {})).toBe('too few cars');
    expect(text('{title}, {n}', { title: 'a\u202eb\nc', n: 5 })).toBe('a b c, 5');
    expect([...text('{title}: x', { title: 'x'.repeat(5000) })!]).toHaveLength(43);
    expect(text('{title}: $& $1 {date}', { title: '{date}$&' })).toBe('{date}$&: $& $1 2027-01-05');
  });
});

it('is quick with two full lists that all belong to one person', () => {
  const at = (i: number) => new Date(Date.parse('2027-01-05T00:00:00Z') + i * 600_000).toISOString();
  const days = Array.from({ length: FIT_LIST_MAX }, (_, i) => ({ title: `d${i}`, date: at(2 * i), end: at(2 * i + 1), driver: 'kim' }));
  const times = Array.from({ length: FIT_LIST_MAX }, (_, i) => ({ who: 'kim', from: at(2 * i + 1), to: at(2 * i + 2) }));
  const value = each({ nothingIn: { tile: 'away', list: 'times', day: 'from', until: 'to', same: { who: 'driver' } } }, { until: 'end', within: 60 });
  const began = performance.now();
  expect(check(value, { plan: { days }, away: { times } })).toMatchObject({ looked: FIT_LIST_MAX, count: 0 });
  expect(performance.now() - began).toBeLessThan(500);
});
