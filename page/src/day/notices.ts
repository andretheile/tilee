// What the hub lists behind the bell, and what the person saw and put away of it.

import { ask, kept, type NoticesResponse } from '../server/index.ts';
import { setIconBadge } from './this-device.ts';

/** The page asks again this often while it is open, besides when the hub says that something changed. */
const EVERY_MS = 60 * 60 * 1000;
/** How many keys the hub takes at once. */
const KEYS_MOST = 200;

export const notices = kept('GET /api/notices');

// The icon on a home screen has the number of the bell.
notices.subscribe(() => {
  const { value } = notices.get();
  if (value) setIconBadge(value.waiting);
});

/** Keeps the list while the person's page is open. Gives back what ends that. */
export function keepNotices(): () => void {
  // What changed while the page was out of sight may have changed the list.
  const onVisibility = () => {
    if (document.visibilityState === 'visible') void notices.load();
  };
  void notices.load();
  const hourly = window.setInterval(() => void notices.load(), EVERY_MS);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    window.clearInterval(hourly);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

/** The hub answers what the person did with the list as it is then. */
const shows = (list: NoticesResponse): void => notices.change(() => list);

/** The person had these in view: they are new no more. */
export async function seeNotices(keys: readonly string[]): Promise<void> {
  if (keys.length > 0) shows(await ask('POST /api/notices/seen', { body: { keys: [...keys] } }));
}

/** Puts one away: something new, a problem until it happens again, or one that only the page knows. */
export async function putAwayNotice(key: string): Promise<void> {
  shows(await ask('POST /api/notices/dismiss', { body: { key } }));
}

/** Puts away what can go of these. The hub leaves out the others. */
export async function clearNotices(keys: readonly string[]): Promise<void> {
  if (keys.length > 0) shows(await ask('POST /api/notices/clear', { body: { keys: keys.slice(0, KEYS_MOST) } }));
}
