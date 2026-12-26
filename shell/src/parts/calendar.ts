// A day as everything writes it, and what a calendar's leaf says besides the date: the week's number, the days left in
// the year and the moon. All of it is calculated from the day in the browser's own time, nothing is asked anywhere.

const DAY_MS = 86_400_000;

/** The day of a time where the person is, YYYY-MM-DD, as the hub and the notes write days. */
export function dayOf(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** The day alone, as a number of days: no hour of summer time comes into a difference of two. */
const dayNumber = (year: number, month: number, day: number): number => Date.UTC(year, month, day) / DAY_MS;

/** How a region counts its weeks: the day they start on (1 Monday to 7 Sunday) and how many days of the year the first one has at least. */
export interface WeekRule {
  firstDay: number;
  minimalDays: number;
}

/** ISO 8601, as in most of Europe: from Monday, and week 1 has the year's first Thursday. */
const ISO_WEEKS: WeekRule = { firstDay: 1, minimalDays: 4 };

/**
 * The region of `locale` as the browser knows it; ISO's weeks where it does not say. A newer browser
 * leaves out `minimalDays`: then a week from Monday is ISO's, and any other counts from 1 January, as
 * in North America.
 */
export function weekRule(locale: string): WeekRule {
  try {
    const known = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => Partial<WeekRule>; weekInfo?: Partial<WeekRule> };
    const { firstDay = ISO_WEEKS.firstDay, minimalDays } = known.getWeekInfo?.() ?? known.weekInfo ?? {};
    return { firstDay, minimalDays: minimalDays ?? (firstDay === ISO_WEEKS.firstDay ? ISO_WEEKS.minimalDays : 1) };
  } catch {
    return ISO_WEEKS;
  }
}

/** The number of the week `day` is in. */
export function weekNumber(day: Date, { firstDay, minimalDays }: WeekRule): number {
  const today = dayNumber(day.getFullYear(), day.getMonth(), day.getDate());
  /** The first day of week 1 of `year`: the week with at least `minimalDays` of January. */
  const start = (year: number): number => {
    const newYear = dayNumber(year, 0, 1);
    // Day 0, 1 January 1970, was a Thursday.
    const into = (((newYear + 4 - firstDay) % 7) + 7) % 7;
    return newYear - into + (7 - into >= minimalDays ? 0 : 7);
  };
  const year = day.getFullYear();
  const first = [start(year + 1), start(year), start(year - 1)].find((at) => at <= today)!;
  return Math.floor((today - first) / 7) + 1;
}

/** How many days of the year come after `day`. */
export function daysLeft(day: Date): number {
  return dayNumber(day.getFullYear(), 11, 31) - dayNumber(day.getFullYear(), day.getMonth(), day.getDate());
}

/**
 * How far the moon is on its way round, from 0 (new) over 0.25 (first quarter) and 0.5 (full) to 1:
 * its elongation from the sun with the largest terms of its motion (Meeus, Astronomical Algorithms,
 * chapter 48), which is right to about an hour.
 */
export function moonAt(at: number): number {
  const centuries = (at / DAY_MS + 2440587.5 - 2451545) / 36525;
  const sin = (degrees: number): number => Math.sin((degrees * Math.PI) / 180);
  const elongation = 297.8501921 + 445267.1114034 * centuries;
  const sun = 357.5291092 + 35999.0502909 * centuries;
  const moon = 134.9633964 + 477198.8675055 * centuries;
  const angle =
    elongation +
    6.289 * sin(moon) -
    2.1 * sin(sun) +
    1.274 * sin(2 * elongation - moon) +
    0.658 * sin(2 * elongation) +
    0.214 * sin(2 * moon) +
    0.11 * sin(elongation);
  return (((angle / 360) % 1) + 1) % 1;
}

export type MoonPhase = 'new' | 'waxing-crescent' | 'first-quarter' | 'waxing' | 'full' | 'waning' | 'last-quarter' | 'waning-crescent';

const TURNS: readonly MoonPhase[] = ['new', 'first-quarter', 'full', 'last-quarter'];
const BETWEEN: readonly MoonPhase[] = ['waxing-crescent', 'waxing', 'waning', 'waning-crescent'];

/** The moon on `day`: one of its four turns on the day it comes to it, as a calendar prints them, else what is between two. */
export function moonOn(day: Date): MoonPhase {
  const quarter = (days: number): number => Math.floor(moonAt(new Date(day.getFullYear(), day.getMonth(), day.getDate() + days).getTime()) * 4);
  const [start, end] = [quarter(0), quarter(1)];
  return start === end ? BETWEEN[start]! : TURNS[end]!;
}
