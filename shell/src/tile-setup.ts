// What this browser keeps of a tile's set-up card (components/TileSetup.tsx), per account and tile:
// that the person chose "Show the tile" while a step was open. Kept in the browser only, never sent to
// the hub; the key holds a hash of the handle (marks.ts), so that the storage names nobody.

import { accountMark } from './parts/account-mark.ts';

/** The key of an account's mark for one of its tiles. */
function tileSetupKey(handle: string, widget: string): string {
  return `tilee.tile-setup:${accountMark(handle)}:${widget}`;
}

/** Whether the person chose to see the tile's page before its steps are done. */
export function tilePageChosen(handle: string, widget: string): boolean {
  try {
    return window.localStorage.getItem(tileSetupKey(handle, widget)) === 'page';
  } catch {
    // No storage: the card shows while a step is open.
    return false;
  }
}

/** Keeps that choice, or takes it away. */
export function keepTilePageChosen(handle: string, widget: string, chosen: boolean): void {
  try {
    if (chosen) window.localStorage.setItem(tileSetupKey(handle, widget), 'page');
    else window.localStorage.removeItem(tileSetupKey(handle, widget));
  } catch {
    // No storage: the choice holds for this page only.
  }
}
