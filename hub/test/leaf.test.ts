// What a calendar's leaf says besides the date (shell/src/calendar.ts): the week, the days left and
// the moon.

import { describe, expect, it } from 'vitest';
import { daysLeft, moonAt, moonOn, weekNumber, weekRule } from '../../shell/src/calendar.ts';
import { dueTokens, folderTokens, lookTones } from '../src/shared/looks/tones.ts';
import { contrastRatio, resolveTheme, themeBase } from '../src/shared/theme.ts';

const day = (text: string): Date => {
  const [y, m, d] = text.split('-').map(Number);
  return new Date(y!, m! - 1, d!, 15, 30);
};

describe('the number of the week', () => {
  const iso = { firstDay: 1, minimalDays: 4 };
  it('is ISO\'s where weeks start on Monday, over the turn of the year too', () => {
    const weeks = ['2026-12-22', '2026-12-31', '2027-01-03', '2027-01-04', '2024-12-29', '2024-12-30', '2025-01-01', '2020-12-31', '2023-01-01', '2026-03-29', '2026-10-25'];
    expect(weeks.map((at) => weekNumber(day(at), iso))).toEqual([52, 53, 53, 1, 52, 1, 1, 53, 52, 13, 43]);
  });

  it('starts on Sunday with 1 January in week 1 where the region counts so', () => {
    const us = { firstDay: 7, minimalDays: 1 };
    expect(['2026-01-01', '2026-01-03', '2026-01-04', '2026-12-26', '2026-12-27', '2027-01-01'].map((at) => weekNumber(day(at), us))).toEqual([1, 1, 2, 52, 1, 1]);
  });

  it('follows the region of the page\'s locale', () => {
    expect(weekRule('de-DE')).toMatchObject(iso);
    expect(weekRule('en-GB')).toMatchObject(iso);
    expect(weekRule('en-US')).toMatchObject({ firstDay: 7, minimalDays: 1 });
    expect(weekRule('no locale')).toEqual(iso);
  });

  it('knows the region\'s rule from a browser that names only the first day', () => {
    const prototype = Intl.Locale.prototype as { getWeekInfo?: () => object };
    const known = prototype.getWeekInfo;
    try {
      prototype.getWeekInfo = function (this: Intl.Locale) {
        return { firstDay: this.region === 'US' ? 7 : 1, weekend: [6, 7] };
      };
      expect(weekRule('de-DE')).toEqual(iso);
      expect(weekRule('en-US')).toEqual({ firstDay: 7, minimalDays: 1 });
    } finally {
      if (known) prototype.getWeekInfo = known;
      else delete prototype.getWeekInfo;
    }
  });
});

it('the days left are those after the day, in a leap year too', () => {
  expect(['2026-12-22', '2026-12-30', '2026-12-31', '2026-01-01', '2028-01-01', '2028-02-29'].map((at) => daysLeft(day(at)))).toEqual([9, 1, 0, 364, 365, 306]);
});

describe('the moon', () => {
  // Turns of the moon from the almanacs, in UTC.
  const TURNS: [string, number][] = [
    ['2000-01-06T18:14Z', 0], ['2000-01-21T04:40Z', 0.5], ['2017-08-21T18:30Z', 0], ['2024-04-08T18:21Z', 0], ['2025-03-14T06:55Z', 0.5], ['2026-08-12T17:37Z', 0], ['2026-12-24T01:28Z', 0.5],
  ];
  it('comes to its turns within two hours of the almanac', () => {
    for (const [at, turn] of TURNS) {
      const off = ((moonAt(Date.parse(at)) - turn + 1.5) % 1) - 0.5;
      expect(Math.abs(off * 29.53 * 24), at).toBeLessThan(2);
    }
  });

  it('is named by its turn on one day only, and by what is between two on the others', () => {
    const names = Array.from({ length: 365 }, (_, i) => moonOn(new Date(2026, 0, 1 + i)));
    for (const turn of ['new', 'first-quarter', 'full', 'last-quarter'] as const) {
      const on = names.flatMap((name, i) => (name === turn ? [i] : []));
      expect(on.length, turn).toBeGreaterThanOrEqual(12);
      for (let i = 1; i < on.length; i++) expect(on[i]! - on[i - 1]!, turn).toBeGreaterThanOrEqual(28);
    }
    const order = names.filter((name, i) => name !== names[i - 1]);
    const round = ['new', 'waxing-crescent', 'first-quarter', 'waxing', 'full', 'waning', 'last-quarter', 'waning-crescent'];
    for (let i = 1; i < order.length; i++) expect(round.indexOf(order[i]!)).toBe((round.indexOf(order[i - 1]!) + 1) % 8);
  });
});

it('the calendar\'s red reads at 7:1, and its tiles keep the board\'s own colours', () => {
  for (const dark of [false, true]) {
    const tokens = resolveTheme(themeBase('leaf'), dark);
    expect(contrastRatio(lookTones(tokens)['--red']!, tokens.bg)).toBeGreaterThanOrEqual(7);
    expect(folderTokens(tokens)).toBe(tokens);
    expect(dueTokens(tokens)).toBe(tokens);
  }
});
