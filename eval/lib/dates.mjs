// Days as a task writes them, relative to the day of the run, in the words of the gallery's examples
// (crates/gallery/src/starters/dates.rs): "@today", "@week+1w", "@month-1m+8d", "@today-85y+6d". A week
// begins on Monday, a month and a year with their first day; what is added goes from left to right, and a
// month without such a day gives its last.

const TOKEN = /^@(today|week|month|year)((?:[+-]\d{1,5}[dwmy])*)$/;

const written = (day) => day.toISOString().slice(0, 10);

/** The day it is at `now` in a time zone, "YYYY-MM-DD". */
export const dateIn = (timeZone, now = new Date()) => now.toLocaleDateString('en-CA', { timeZone });

function begun(what, today) {
  const day = new Date(`${today}T00:00:00Z`);
  if (what === 'week') day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  if (what === 'month' || what === 'year') day.setUTCDate(1);
  if (what === 'year') day.setUTCMonth(0);
  return day;
}

function moved(day, amount, unit) {
  const to = new Date(day);
  if (unit === 'd' || unit === 'w') {
    to.setUTCDate(day.getUTCDate() + amount * (unit === 'w' ? 7 : 1));
  } else {
    to.setUTCMonth(day.getUTCMonth() + amount * (unit === 'y' ? 12 : 1));
    // Past the month's end JavaScript goes on into the next month: back to the last day of the one that is meant.
    if (to.getUTCDate() !== day.getUTCDate()) to.setUTCDate(0);
  }
  return to;
}

/** The value with every text that is such a day written as it is on `today` ("YYYY-MM-DD"). */
export function resolveDates(value, today) {
  if (typeof value === 'string') {
    const [, what, steps] = TOKEN.exec(value) ?? [];
    if (!what) return value;
    return written([...steps.matchAll(/([+-]\d+)(\w)/g)].reduce((day, [, amount, unit]) => moved(day, Number(amount), unit), begun(what, today)));
  }
  if (Array.isArray(value)) return value.map((inner) => resolveDates(inner, today));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, resolveDates(inner, today)]));
  return value;
}
