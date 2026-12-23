// Today's leaf of a tear-off calendar, in a look that has one (looks.ts, `calendar`): the date large,
// the week, the moon and how much of the year is left. A screen reader gets it as one sentence.

import { daysLeft, moonAt, moonOn, weekNumber, weekRule, type MoonPhase } from '../calendar.ts';
import { formatDate, locale, t } from '../i18n/index.ts';

const MOON_TEXT: Record<MoonPhase, () => string> = {
  new: () => t('New moon'),
  'waxing-crescent': () => t('Waxing crescent'),
  'first-quarter': () => t('First quarter'),
  waxing: () => t('Waxing moon'),
  full: () => t('Full moon'),
  waning: () => t('Waning moon'),
  'last-quarter': () => t('Last quarter'),
  'waning-crescent': () => t('Waning crescent'),
};

/** `day`: any moment of it. The leaf changes at midnight with it, and nothing on it moves. */
export function CalendarLeaf({ day }: { day: Date }) {
  const left = daysLeft(day);
  const week = t('Week {n}', { n: weekNumber(day, weekRule(locale())) });
  const rest = left > 0 ? t('{n} day left|{n} days left', { n: left }) : t('Last day of the year');
  const moon = MOON_TEXT[moonOn(day)]();
  return (
    <div className="day-leaf" data-sunday={day.getDay() === 0 ? '' : undefined}>
      <p className="sr-only">{`${[formatDate(day, { dateStyle: 'full' }), week, moon, rest].join('. ')}.`}</p>
      <div className="day-leaf-sheet" aria-hidden="true">
        <span className="day-leaf-binding" />
        <span className="day-leaf-month">{formatDate(day, { month: 'long' })}</span>
        <span className="day-leaf-year">{formatDate(day, { year: 'numeric' })}</span>
        <span className="day-leaf-day">{day.getDate()}</span>
        <span className="day-leaf-weekday">{formatDate(day, { weekday: 'long' })}</span>
        <span className="day-leaf-foot">
          <span>{week}</span>
          <span title={moon}>
            <Moon at={new Date(day.getFullYear(), day.getMonth(), day.getDate(), 21)} />
          </span>
          <span>{rest}</span>
        </span>
      </div>
    </div>
  );
}

const R = 13;

/** The moon as it stands that evening: a dark disc and its lit part, from the right while it grows (the northern sky). */
function Moon({ at }: { at: Date }) {
  const turn = moonAt(at.getTime());
  const waxing = turn < 0.5 ? 1 : 0;
  // The edge of the light: half an ellipse, bent to one side before the half moon and to the other after it.
  const edge = Math.cos(turn * 2 * Math.PI);
  const lit = `M15 2A${R} ${R} 0 0 ${waxing} 15 28A${(Math.abs(edge) * R).toFixed(2)} ${R} 0 0 ${edge < 0 ? waxing : 1 - waxing} 15 2Z`;
  return (
    <svg className="day-leaf-moon" viewBox="0 0 30 30">
      <circle cx="15" cy="15" r={R} />
      <path d={lit} />
    </svg>
  );
}
