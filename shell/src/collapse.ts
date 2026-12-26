// A tile collapsed to its bar (components/Tile.tsx, the grid in components/Board.tsx). The person's
// choice is kept with the board (`collapsed` on the tile's entry of board.json); without one, a tile is
// collapsed exactly while its page says it has nothing to show (`board:empty`, from `is-empty` on its
// body). Those reports live here: what the tiles on the screen say now, for the grid that lays them out,
// and in this browser the last one of each tile, so that the board does not jump when it loads. The
// key holds a hash of the handle (marks.ts), so that the storage names nobody; the truth is the tile's
// report.

import { useSyncExternalStore } from 'react';
import { accountMark } from './parts/account-mark.ts';

/** The key of an account's last report of one of its tiles. */
function emptyKey(handle: string, widget: string): string {
  return `tilee.tile-empty:${accountMark(handle)}:${widget}`;
}

/** Whether the tile said last, in this browser, that it has nothing to show. */
export function lastEmpty(handle: string, widget: string): boolean {
  try {
    return window.localStorage.getItem(emptyKey(handle, widget)) === 'empty';
  } catch {
    // No storage: open until the tile says otherwise.
    return false;
  }
}

/** Keeps the tile's report for the next load. */
export function keepEmpty(handle: string, widget: string, empty: boolean): void {
  try {
    if (empty) window.localStorage.setItem(emptyKey(handle, widget), 'empty');
    else window.localStorage.removeItem(emptyKey(handle, widget));
  } catch {
    // No storage: the report holds for this page only.
  }
}

/** The tiles on the screen that are collapsed by themselves now: their page is shown and says it is empty. */
const quiet = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

/** A tile on the screen says whether it is collapsed by itself now (false also when it goes). */
export function setQuiet(widget: string, value: boolean): void {
  if (quiet.has(widget) === value) return;
  if (value) quiet.add(widget);
  else quiet.delete(widget);
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a tile on the screen is collapsed by itself now; the caller renders again when that changes. */
export function useQuiet(): (widget: string) => boolean {
  useSyncExternalStore(subscribe, () => version);
  return (widget) => quiet.has(widget);
}
