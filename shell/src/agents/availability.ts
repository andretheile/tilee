// How long an agent is available, as the page tells it: signed in (always, or
// with time left), paused, its time up while the workspace has not signed it out yet, signed out
// because the time was up, or simply not signed in. The agents panel, the chat and the sign-in
// dialog all ask this one function, so that they never disagree.

import type { AgentInfo } from '../server/index.ts';
import type { StaySignedIn } from '../shared/index.ts';
import { formatDate, t } from '../i18n/index.ts';

export type Availability =
  /** Signed in; `until` is when the time the user chose ends, null for always. */
  | { kind: 'ready'; until: number | null }
  /** Paused until `until`, or until resumed (null). Nothing that needs the model runs. */
  | { kind: 'paused'; until: number | null }
  /** The time is up and the workspace has not signed the agent out yet (it may be offline). */
  | { kind: 'time-up'; at: number }
  /** Signed out because the time the user chose was up. */
  | { kind: 'ended'; at: number }
  | { kind: 'signed-out' }
  /** The CLI cannot tell without spending usage. */
  | { kind: 'unknown' };

const hours = (n: number): string => t('{n} hour|{n} hours', { n });

/** The labels in the page's language: read when they are shown. */
export const STAY_LABELS: Record<StaySignedIn, string> = {
  get always() {
    return t('Always');
  },
  get 1() {
    return hours(1);
  },
  get 4() {
    return hours(4);
  },
  get 12() {
    return hours(12);
  },
  get 24() {
    return hours(24);
  },
};

/** The pauses the panel offers: hours, or null for "until I resume". */
export const PAUSE_CHOICES: { hours: number | null; readonly label: string }[] = [
  {
    hours: 1,
    get label() {
      return hours(1);
    },
  },
  {
    hours: 8,
    get label() {
      return hours(8);
    },
  },
  {
    hours: null,
    get label() {
      return t('Until I resume');
    },
  },
];

const time = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

export function availability(agent: AgentInfo | undefined, now: number): Availability {
  if (!agent) return { kind: 'signed-out' };
  const access = agent.access;
  const until = time(access?.signedInUntil);
  const pausedUntil = time(access?.pausedUntil);
  if (agent.signedIn === false) return until !== null && until <= now ? { kind: 'ended', at: until } : { kind: 'signed-out' };
  // A pause with an end is over at that time, also on a page that is open.
  if (access?.paused && (pausedUntil === null || pausedUntil > now)) return { kind: 'paused', until: pausedUntil };
  if (until !== null && until <= now) return { kind: 'time-up', at: until };
  if (agent.signedIn === null) return { kind: 'unknown' };
  return { kind: 'ready', until };
}

/** Whether a chat message or a routine can start now. */
export function canRun(state: Availability): boolean {
  return state.kind === 'ready' || state.kind === 'unknown';
}

/** "3 h 12 min", "42 min", "less than a minute". */
export function leftText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t('less than a minute');
  const whole = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (whole === 0) return t('{minutes} min', { minutes: rest });
  return rest === 0 ? t('{hours} h', { hours: whole }) : t('{hours} h {minutes} min', { hours: whole, minutes: rest });
}

/** The time of day in the viewer's own way of writing it: "18:30", or "6:30 PM". */
function clock(at: number): string {
  return formatDate(at, { hour: 'numeric', minute: '2-digit' });
}

/** Which day it is, when it is not today: tomorrow, yesterday, or another day named ("Fri", "3 Dec"); null for today. */
function dayOf(at: number, now: number): { kind: 'tomorrow' } | { kind: 'yesterday' } | { kind: 'other'; name: string } | null {
  const day = (ms: number) => new Date(ms).toDateString();
  if (day(at) === day(now)) return null;
  if (day(at) === day(now + 24 * 60 * 60 * 1000)) return { kind: 'tomorrow' };
  if (day(at) === day(now - 24 * 60 * 60 * 1000)) return { kind: 'yesterday' };
  if (Math.abs(at - now) < 6 * 24 * 60 * 60 * 1000) return { kind: 'other', name: formatDate(at, { weekday: 'short' }) };
  return { kind: 'other', name: formatDate(at, { day: 'numeric', month: 'short' }) };
}

/** "at 18:30", "tomorrow at 7:00", "on Fri at 18:30": after "signs it out" or "was up". */
export function atText(at: number, now: number): string {
  const day = dayOf(at, now);
  const time = clock(at);
  if (day === null) return t('at {time}', { time });
  if (day.kind === 'tomorrow') return t('tomorrow at {time}', { time });
  if (day.kind === 'yesterday') return t('yesterday at {time}', { time });
  return t('on {day} at {time}', { day: day.name, time });
}

/** "18:30", "tomorrow at 7:00", "Fri at 18:30": after "until". */
export function untilText(at: number, now: number): string {
  const day = dayOf(at, now);
  const time = clock(at);
  if (day === null) return time;
  if (day.kind === 'tomorrow') return t('tomorrow at {time}', { time });
  if (day.kind === 'yesterday') return t('yesterday at {time}', { time });
  return t('{day} at {time}', { day: day.name, time });
}

/** The deadlines at which an agent's availability changes by itself, for a timer. */
export function deadlines(agent: AgentInfo | undefined): number[] {
  return [time(agent?.access?.signedInUntil), time(agent?.access?.pausedUntil)].filter((t): t is number => t !== null);
}
