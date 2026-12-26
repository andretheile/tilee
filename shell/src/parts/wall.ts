// The wall mode: this browser shows the board all day, as an old tablet on a kitchen wall does. No bar,
// chat, dock or notice, only the tiles; what such a screen needs besides is in page/Wall.tsx.
// Like lite (lite.ts) it belongs to this browser, never to the account: `?wall=1` in the address
// keeps it, `?wall=0` drops it, the settings and the wall's own way out load the page with one of them,
// and it is decided once, when the page loads. A browser that refuses storage follows the address.

import { t } from '../i18n/index.ts';

const STORAGE_KEY = 'board-wall';
const NIGHT_KEY = 'board-wall-night';

function decide(): boolean {
  const asked = new URLSearchParams(window.location.search).get('wall');
  try {
    if (asked === '1') localStorage.setItem(STORAGE_KEY, '1');
    else if (asked === '0') localStorage.removeItem(STORAGE_KEY);
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return asked === '1';
  }
}

/** Whether this load is a wall's. */
export const wall = decide();

/** Loads the board as a wall's, or as everywhere else again. */
export function chooseWall(on: boolean): void {
  window.location.assign(`/?wall=${on ? '1' : '0'}`);
}

/** When the wall is black, in the device's own time: "22:00" to "06:00". */
export interface Night {
  on: boolean;
  from: string;
  to: string;
}

const FIRST_NIGHT: Night = { on: true, from: '22:00', to: '06:00' };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function readNight(): Night {
  try {
    const kept = JSON.parse(localStorage.getItem(NIGHT_KEY) ?? 'null') as Partial<Night> | null;
    if (kept && TIME.test(kept.from ?? '') && TIME.test(kept.to ?? '')) return { on: kept.on !== false, from: kept.from!, to: kept.to! };
  } catch {
    // No storage, or something else in it: the first times.
  }
  return FIRST_NIGHT;
}

/** Keeps the times in this browser; one that is not whole yet (a field being typed in) is not kept. */
export function keepNight(night: Night): void {
  if (!TIME.test(night.from) || !TIME.test(night.to)) return;
  try {
    localStorage.setItem(NIGHT_KEY, JSON.stringify(night));
  } catch {
    // This browser keeps nothing: the first times go on.
  }
}

/** Whether `at` lies in the night, which may go over midnight. The same time twice is no night. */
export function isNight(night: Night, at: Date): boolean {
  if (!night.on) return false;
  const now = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  return night.from <= night.to ? now >= night.from && now < night.to : now >= night.from || now < night.to;
}

/** Whether this browser can keep the screen awake (only on https). */
export const canStayAwake = 'wakeLock' in navigator;

/** What to do where the page cannot keep the screen awake. */
export function screenHint(): string {
  return t('This browser cannot keep the screen awake: switch off the automatic lock in the device’s own settings.');
}
