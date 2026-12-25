// What the page says of a routine: when it runs, how its last run went, what a change of it would change, and why
// something with it could not be done.

import { errorSentence, notWoken, offlineSentence } from '../error-sentence.ts';
import { relativeTime } from '../hooks.ts';
import { formatDate, language, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { cannotText, levelName } from '../internet.ts';
import { HubError } from '../request.ts';
import type { Routine, RoutineAllowed, RoutineAsker, RoutineLastRun, RoutineSchedule, Weekday } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { AGENT_SERVICES, INTERNET_LEVELS, internetFit, type InternetFit, type InternetLevel } from '../shared/index.ts';
import type { Surroundings } from './surroundings.ts';

export const WEEK: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** A time of day in the page's language and the browser's time zone: "07:05". */
export function clockTime(ms: number): string {
  return formatDate(ms, { hour: '2-digit', minute: '2-digit' });
}

/** A weekday's name in the page's language: "Monday", "Mon"; "Montag", "Mo.". 1 January 2024 was a Monday. */
export function dayName(day: Weekday, form: 'long' | 'short'): string {
  return formatDate(Date.UTC(2024, 0, 1 + WEEK.indexOf(day), 12), { weekday: form, timeZone: 'UTC' });
}

export function errorText(error: unknown): string {
  if (notWoken(error)) return errorSentence(error);
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return offlineSentence(error);
      case 'routine_running':
        return t('A routine is running already. Try again when it is done.');
      case 'daily_limit':
        return t('Today’s routine runs are used up. Routines wait for tomorrow.');
      case 'no_active_agent':
        return t('Connect your AI first.');
      case 'not_signed_in':
        return t('Connect your AI again first.');
      case 'not_approved':
        return t('This routine waits for you: allow it first.');
      case 'on_event_needs_widget':
        return t('Choose the tile it keeps current first: only that tile can ask for it.');
      default:
        return errorSentence(error);
    }
  }
  return t("Can't reach the server. Check your connection.");
}

/** "07:00", "07:00 and 19:00", "07:00, 11:00, 15:00 and 19:00". */
function timesText(times: readonly string[]): string {
  if (times.length <= 1) return times.join('');
  return t('{list} and {last}', { list: times.slice(0, -1).join(', '), last: times.at(-1)! });
}

/**
 * "Every day at 07:00", "Weekdays at 07:00 and 19:00", "Mon, Wed at 18:30", "Every hour", "Every 45 minutes",
 * "On day 22 of the month at 10:00".
 * `inline` is the form inside a sentence: all lowercase in English; in German only the
 * first letter, and not of a list of days ("Mo., Mi. um 18:30"), whose names keep their capitals.
 */
export function scheduleText(schedule: RoutineSchedule, inline = false): string {
  const text = scheduleWords(schedule);
  if (!inline) return text;
  if (language() === 'en') return text.toLowerCase();
  const list = schedule.kind === 'daily' && (schedule.days?.length ?? 0) > 1 && (schedule.days?.length ?? 0) < 7 && !isWeekdays(schedule.days ?? []) && !isWeekend(schedule.days ?? []);
  return list ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

const isWeekdays = (days: readonly Weekday[]) => days.length === 5 && !days.includes('sat') && !days.includes('sun');
const isWeekend = (days: readonly Weekday[]) => days.length === 2 && days.includes('sat') && days.includes('sun');

function scheduleWords(schedule: RoutineSchedule): string {
  if (schedule.kind === 'every') {
    const { minutes } = schedule;
    if (minutes % 60 === 0) return minutes === 60 ? t('Every hour') : t('Every {hours} hours', { hours: minutes / 60 });
    return t('Every {minutes} minutes', { minutes });
  }
  if (schedule.kind === 'monthly') return t('On day {day} of the month at {time}', { day: schedule.day, time: schedule.time });
  const days = schedule.days ?? [];
  const time = timesText(schedule.times);
  if (days.length === 0 || days.length === 7) return t('Every day at {time}', { time });
  if (isWeekdays(days)) return t('Weekdays at {time}', { time });
  if (isWeekend(days)) return t('Weekends at {time}', { time });
  if (days.length === 1) return t('{day}s at {time}', { day: dayName(days[0]!, 'long'), time });
  return t('{days} at {time}', { days: WEEK.filter((day) => days.includes(day)).map((day) => dayName(day, 'short')).join(', '), time });
}

type LastState = 'none' | 'running' | 'ok' | 'failed' | 'skipped';

export function lastState(last: RoutineLastRun | null): LastState {
  if (!last) return 'none';
  if (last.skipped) return 'skipped';
  if (last.ok === null) return 'running';
  return last.ok ? 'ok' : 'failed';
}

/**
 * What the last run was given of the internet, once it has ended and
 * the workspace said: as chosen, less, or more than chosen, which stopped it.
 */
export function givenText(last: RoutineLastRun | null): { text: string; more: boolean } | null {
  const internet = last?.internet;
  if (!internet || !internet.given || last.ok === null) return null;
  const { asked, given } = internet;
  if (given === asked) return { text: t('Internet: {level}', { level: levelName(given) }), more: false };
  const less = INTERNET_LEVELS.indexOf(given) < INTERNET_LEVELS.indexOf(asked);
  return less
    ? { text: t('Internet: {given}, less than “{asked}”', { given: levelName(given), asked: levelName(asked) }), more: false }
    : {
        text: t('Given more internet than you chose: {given}, not “{asked}”. It was stopped at once.', { given: levelName(given), asked: levelName(asked) }),
        more: true,
      };
}

export function lastText(last: RoutineLastRun | null, now: number): string {
  if (!last) return t('Not run yet');
  const when = relativeTime(last.at, now);
  // A skipped run's reason and a failed run's message: the hub's and the runner's sentences, in the
  // page's language by their codes.
  const message = last.message ? saidText(last.message, last.messageSaid) : null;
  if (last.skipped) return t('{reason} ({when})', { reason: message ?? t('Skipped'), when });
  if (last.ok === null) return t('Running now');
  if (last.ok) return t('Ran {when}', { when });
  return message ? t('Failed {when}: {message}', { when, message }) : t('Failed {when}', { when });
}

/** What asked for a run. */
export function askerText(by: RoutineAsker): string {
  switch (by) {
    case 'schedule':
      return t('On its schedule');
    case 'user':
      return t('Run by you');
    case 'refresh':
      return t('Asked for by its tile’s refresh script');
    case 'job':
      return t('Asked for by a job of its tile');
  }
}

/** What differs between two of what a routine does: each field that does, as it was and as it is then. */
export function differences(was: RoutineAllowed, is: RoutineAllowed, titleOf: (name: string) => string): { field: string; label: string; before: string; after: string }[] {
  const speaks = (quiet: boolean) => (quiet ? t('only when there is something to say') : t('every time'));
  const keeps = (widget: string | null) => (widget ? titleOf(widget) : t('no tile'));
  const reaches = (level: InternetLevel | null) => (level ? levelName(level) : t('your level for routines'));
  const out: { field: string; label: string; before: string; after: string }[] = [];
  if (was.title !== is.title) out.push({ field: 'title', label: t('Name#routine'), before: was.title, after: is.title });
  if (JSON.stringify(was.schedule) !== JSON.stringify(is.schedule)) {
    out.push({ field: 'schedule', label: t('When'), before: was.schedule ? scheduleText(was.schedule) : t('unknown'), after: scheduleText(is.schedule) });
  }
  if (was.quiet !== is.quiet) out.push({ field: 'quiet', label: t('Answers'), before: speaks(was.quiet), after: speaks(is.quiet) });
  if (was.widget !== is.widget) out.push({ field: 'widget', label: t('Keeps current'), before: keeps(was.widget), after: keeps(is.widget) });
  if (was.internet !== is.internet) out.push({ field: 'internet', label: t('Internet'), before: reaches(was.internet), after: reaches(is.internet) });
  if (was.prompt !== is.prompt) out.push({ field: 'prompt', label: t('What the assistant does'), before: was.prompt, after: is.prompt });
  return out;
}

/** What an agent changed since the user allowed the routine. Empty for a routine the user never allowed. */
export function routineChanges(routine: Routine, titleOf: (name: string) => string = (name) => name): ReturnType<typeof differences> {
  return routine.lastAllowed ? differences(routine.lastAllowed, routine, titleOf) : [];
}

/**
 * What the agent that runs routines does with a routine's level of internet:
 * the routine's own level, else the user's level for routines. Null when the agent gives that level,
 * or its runner has not reported it.
 */
export function routineInternet({ agents, level: forAll }: Pick<Surroundings, 'agents' | 'level'>, routine: Routine): { fit: InternetFit; text: string; own: boolean } | null {
  const active = agents?.active ?? null;
  const levels = active ? agents?.agents[active]?.internetLevels : undefined;
  const level = routine.internet ?? forAll;
  if (!active || !levels || !level) return null;
  const fit = internetFit(level, levels);
  const text = cannotText(AGENT_SERVICES[active], level, levels);
  if (!fit || fit.kind === 'gives' || !text) return null;
  return { fit, text, own: routine.internet !== null };
}

/** Where the routine's level is changed: its own in the form, else the user's for routines in the settings. */
export function whereToChange(own: boolean): string {
  return own ? t('Change its internet with Edit.') : t('It follows your level for routines, in {place}.', { place: settingsPlace('agent') });
}

/** The proposal's "When": the schedule, whether it is switched on, and whether it speaks every time. */
export function proposalWhen(routine: Routine): string {
  const schedule = scheduleText(routine.schedule);
  if (routine.enabled) return routine.quiet ? t('{schedule}, quiet', { schedule }) : t('{schedule}, answers every time', { schedule });
  return routine.quiet ? t('{schedule} (switched off), quiet', { schedule }) : t('{schedule} (switched off), answers every time', { schedule });
}
