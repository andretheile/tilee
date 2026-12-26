// The entries of the list behind the bell: the hub's, with the page's words, and the problems that only the page knows.

import { fullTime, relativeTime } from '../parts/hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import type { NoticeWords, PageProblem } from '../parts/notice.ts';
import type { NoticeEntry, NoticeGroup } from '../server/index.ts';
import { putAwayNotice } from './notices.ts';

export const GROUPS = ['waiting', 'problems', 'new', 'admin'] as const satisfies readonly NoticeGroup[];

export interface Entry {
  key: string;
  kind: string;
  group: NoticeGroup;
  at: string | null;
  isUnread: boolean;
  words: NoticeWords;
  /** How it is put away; null where it stays until what it is about is done. */
  putAway: NonNullable<NoticeWords['putAway']> | null;
}

const goes = (key: string, title: string, gone?: () => void): Entry['putAway'] => ({
  label: t('Dismiss'),
  name: t('Dismiss “{title}”', { title }),
  run: async () => {
    await putAwayNotice(key);
    gone?.();
  },
});

/** What an entry of any kind has. */
type Any = Pick<NoticeEntry, 'key' | 'kind' | 'group' | 'at' | 'unread' | 'dismissable'>;

/** Null for one that shows elsewhere on the page. */
export function entryOf({ key, kind, group, at, unread, dismissable }: Any, words: NoticeWords | null): Entry | null {
  return words && { key, kind, group, at, isUnread: unread === true, words, putAway: words.putAway ?? (dismissable ? goes(key, words.title) : null) };
}

/** `canGo`: a hub with accounts keeps what a person put away; without accounts nothing can be. */
export function entryOfPage({ key, gone, ...words }: PageProblem, canGo: boolean): Entry {
  return { key, kind: key.split(':')[1]!, group: 'problems', at: null, isUnread: false, words, putAway: canGo ? goes(key, words.title, gone) : null };
}

/** What the bell's dot says: a problem; something that waits, is new and unread, or is the administrator's to do; or nothing. */
export type Dot = 'problem' | 'waits' | null;

export function dotOf(entries: readonly Entry[]): Dot {
  if (entries.some(({ group, words }) => group === 'problems' && !words.isQuiet)) return 'problem';
  // The administrator's entries wait as Waiting ones do, but for the count of who has not accepted the terms, which simply stays.
  if (entries.some(({ group, isUnread, kind }) => group === 'waiting' || (group === 'new' && isUnread) || (group === 'admin' && kind !== 'admin-terms'))) return 'waits';
  return null;
}

/** An entry's time: the clock today, else how long ago or ahead. */
export function timeText(at: string, now: number): string {
  return Number.isFinite(Date.parse(at)) ? (clockToday(at, now) ?? relativeTime(at, now)) : '';
}

/** A time within a sentence ("since 09:00"): the clock today, else the day with it. */
export function clockOrDay(at: string, now: number): string {
  return clockToday(at, now) ?? fullTime(at);
}

/** Null on another day, or ahead. */
function clockToday(at: string, now: number): string | null {
  const time = Date.parse(at);
  return new Date(now).toDateString() === new Date(time).toDateString() && time <= now ? formatDate(time, { hour: '2-digit', minute: '2-digit' }) : null;
}
