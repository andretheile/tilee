// What this browser keeps of a tile's job strip (components/Jobs.tsx), per account and tile: the run
// whose result the person put away. Kept in the browser only, never sent to the hub; the key holds a
// hash of the handle (marks.ts), so that the storage names nobody.

import { accountMark } from './marks.ts';

/** The key of an account's mark for one of its tiles. */
function resultKey(handle: string, widget: string): string {
  return `tilee.job-result:${accountMark(handle)}:${widget}`;
}

/** The run of the tile whose result the person put away, if any. */
export function resultPutAway(handle: string, widget: string): string | null {
  try {
    return window.localStorage.getItem(resultKey(handle, widget));
  } catch {
    // No storage: every result shows.
    return null;
  }
}

/** Keeps that a run's result was put away; the tile's next run shows its own. */
export function keepResultPutAway(handle: string, widget: string, run: string): void {
  try {
    window.localStorage.setItem(resultKey(handle, widget), run);
  } catch {
    // No storage: the result is away for this page only.
  }
}
