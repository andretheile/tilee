// When a routine runs, as its form asks it: at times of a day, every few minutes, or once a month.

import { PlusIcon, TrashIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import type { RoutineSchedule, Weekday } from '../server/index.ts';
import { ROUTINE_DAY_MAX, ROUTINE_TIMES_MAX } from '../shared/index.ts';
import { dayName, WEEK } from './routine-words.ts';

const EVERY_MIN = 15;

/** What stands in the fields, also in those of the kinds that are not chosen: going back to one finds it as it was. */
export interface When {
  kind: RoutineSchedule['kind'];
  times: readonly string[];
  days: readonly Weekday[];
  minutes: string;
  monthDay: string;
  monthTime: string;
}

/** The fields for a routine as it is, or for a new one. */
export function whenOf(schedule: RoutineSchedule | undefined): When {
  const when: When = { kind: schedule?.kind ?? 'daily', times: ['07:00'], days: [], minutes: '60', monthDay: '1', monthTime: '10:00' };
  switch (schedule?.kind) {
    case 'daily':
      return { ...when, times: schedule.times, days: schedule.days ?? [] };
    case 'every':
      return { ...when, minutes: String(schedule.minutes) };
    case 'monthly':
      return { ...when, monthDay: String(schedule.day), monthTime: schedule.time };
    default:
      return when;
  }
}

const isTime = (time: string) => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time);

/** The schedule that the fields say; or in a sentence what is wrong with them. */
export function scheduleOf({ kind, times, days, minutes, monthDay, monthTime }: When): RoutineSchedule | string {
  if (kind === 'every') {
    const n = Number(minutes);
    if (!Number.isInteger(n) || n < EVERY_MIN) return t('Run it every {minutes} minutes or less often.', { minutes: EVERY_MIN });
    return { kind, minutes: n };
  }
  if (kind === 'monthly') {
    const day = Number(monthDay);
    if (!Number.isInteger(day) || day < 1 || day > ROUTINE_DAY_MAX) return t('Choose a day from 1 to {max}: every month has it.', { max: ROUTINE_DAY_MAX });
    return isTime(monthTime) ? { kind, day, time: monthTime } : t('Choose a time of day.');
  }
  if (!times.every(isTime)) return t('Choose a time of day.');
  // Each time once, in order; no day, or all of them, is every day.
  const chosen = [...new Set(times)].sort();
  return days.length === 0 || days.length === 7 ? { kind, times: chosen } : { kind, times: chosen, days: [...days] };
}

/** A time for "Add a time": the first whole hour after the last one that is not taken, else after midnight. */
function laterTime(times: readonly string[]): string {
  const last = Number((times.at(-1) ?? '07:00').slice(0, 2));
  for (let step = 1; step <= 24; step++) {
    const time = `${String((last + step) % 24).padStart(2, '0')}:00`;
    if (!times.includes(time)) return time;
  }
  return '12:00';
}

interface WhenProps {
  when: When;
  onChange: (change: Partial<When>) => void;
}

export function RoutineWhen({ when, onChange }: WhenProps) {
  const Fields = { daily: Daily, every: Every, monthly: Monthly }[when.kind];
  return (
    <fieldset className="field routine-when">
      <legend className="field-label">{t('When')}</legend>
      <div className="segmented segmented-wrap" role="radiogroup" aria-label={t('Kind of schedule')}>
        <label>
          <input type="radio" name="kind" checked={when.kind === 'daily'} onChange={() => onChange({ kind: 'daily' })} />
          <span>{t('At a time of day')}</span>
        </label>
        <label>
          <input type="radio" name="kind" checked={when.kind === 'every'} onChange={() => onChange({ kind: 'every' })} />
          <span>{t('Every few minutes')}</span>
        </label>
        <label>
          <input type="radio" name="kind" checked={when.kind === 'monthly'} onChange={() => onChange({ kind: 'monthly' })} />
          <span>{t('Once a month')}</span>
        </label>
      </div>
      <Fields when={when} onChange={onChange} />
    </fieldset>
  );
}

function Daily({ when: { times, days }, onChange }: WhenProps) {
  return (
    <div className="routine-daily">
      <div className="routine-times" role="group" aria-label={t('Times of day')}>
        {times.map((time, i) => (
          <span key={i} className="routine-time-item">
            <input
              className="input routine-time"
              type="time"
              aria-label={times.length > 1 ? t('Time of day {n}', { n: i + 1 }) : t('Time of day')}
              step={60}
              required
              value={time}
              onChange={(e) => onChange({ times: times.map((x, j) => (j === i ? e.target.value : x)) })}
            />
            {times.length > 1 && (
              <button type="button" className="icon-button" aria-label={t('Remove {time}', { time: time || t('this time') })} title={t('Remove')} onClick={() => onChange({ times: times.filter((_, j) => j !== i) })}>
                <TrashIcon size={13} />
              </button>
            )}
          </span>
        ))}
        {times.length < ROUTINE_TIMES_MAX && (
          <button type="button" className="button button-small" onClick={() => onChange({ times: [...times, laterTime(times)] })}>
            <PlusIcon size={13} /> {t('Add a time')}
          </button>
        )}
      </div>
      <div className="day-chips" role="group" aria-label={t('Days (none means every day)')}>
        {WEEK.map((day) => (
          <label key={day} className="day-chip" title={dayName(day, 'long')}>
            <input
              type="checkbox"
              aria-label={dayName(day, 'long')}
              checked={days.includes(day)}
              onChange={(e) => onChange({ days: e.target.checked ? [...days, day] : days.filter((x) => x !== day) })}
            />
            <span>{dayName(day, 'short')}</span>
          </label>
        ))}
      </div>
      {/* None picked is every day, which the days themselves do not show. */}
      <span className="field-hint">{days.length === 0 && t('Every day.')}</span>
    </div>
  );
}

function Monthly({ when: { monthDay, monthTime }, onChange }: WhenProps) {
  // "On day [ 22 ] of the month at [ 10:00 ]": one sentence with the fields in their places, in each language.
  const month = t('On day {day} of the month at {time}#field', { day: '{day}', time: '{time}' }).split(/(\{day\}|\{time\})/).map((part) => part.trim()).filter(Boolean);
  return (
    <div className="routine-every">
      {month.map((part) =>
        part === '{day}' ? (
          <input
            key={part}
            className="input routine-minutes"
            type="number"
            aria-label={t('Day of the month')}
            min={1}
            max={ROUTINE_DAY_MAX}
            step={1}
            inputMode="numeric"
            value={monthDay}
            onChange={(e) => onChange({ monthDay: e.target.value })}
          />
        ) : part === '{time}' ? (
          <input key={part} className="input routine-time" type="time" aria-label={t('Time of day')} step={60} required value={monthTime} onChange={(e) => onChange({ monthTime: e.target.value })} />
        ) : (
          <span key={part}>{part}</span>
        ),
      )}
    </div>
  );
}

function Every({ when: { minutes }, onChange }: WhenProps) {
  // "Every [ 60 ] minutes", as a sentence too.
  const [before = '', after = ''] = t('Every {minutes} minutes#field', { minutes: '{minutes}' }).split('{minutes}').map((part) => part.trim());
  return (
    <div className="routine-every">
      {before && <span>{before}</span>}
      <input
        className="input routine-minutes"
        type="number"
        aria-label={t('Minutes between runs')}
        min={EVERY_MIN}
        step={5}
        inputMode="numeric"
        value={minutes}
        onChange={(e) => onChange({ minutes: e.target.value })}
      />
      {after && <span>{after}</span>}
    </div>
  );
}
