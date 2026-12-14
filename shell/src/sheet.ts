// Opening a tile: at rest a tile is its cover, and its title opens it as a sheet over the page it is
// on, at the tile's own address: `/widget/<name>` for one of the person's own, `/shared/<owner>/<name>`
// for someone else's. Opening pushes a history entry, so that the browser's Back (and a phone's back
// gesture) closes the sheet; a link to the address opens the sheet over the board, or, for someone
// else's tile, over Shared with me.

import { parseWidgetRef } from '@tilee/hub/shared';
import { navigate, pushedEntry } from './hooks.ts';

export const WIDGET_ROUTE = /^\/widget\/([a-z0-9][a-z0-9-]{0,39})\/?$/;
export const SHARED_WIDGET_ROUTE = /^\/shared\/([a-z0-9][a-z0-9_-]{0,39})\/([a-z0-9][a-z0-9-]{0,39})\/?$/;

/** The marker of the history entry an opened sheet pushed. */
const SHEET_ENTRY = 'sheet';
/** Kept with that entry when someone else's tile was opened from the board: the sheet lies over the board. */
const OVER_BOARD = 'overBoard';

/** Where a tile opens: one of the person's own by its name, someone else's (`@owner/name`) by both. */
export function tileAddress(name: string): string {
  const ref = parseWidgetRef(name);
  return ref ? `/shared/${ref.owner}/${ref.name}` : `/widget/${name}`;
}

/** Opens a tile's sheet over the page it is on: the board, or Shared with me. */
export function openTile(name: string, over: 'board' | 'shared'): void {
  navigate(tileAddress(name), { state: { [SHEET_ENTRY]: true, ...(over === 'board' ? { [OVER_BOARD]: true } : {}) }, scroll: false });
}

/** Whether the sheet of someone else's tile at this address lies over the board (else over Shared with me). */
export function sharedSheetOverBoard(): boolean {
  return pushedEntry(OVER_BOARD);
}

/**
 * The tile a board's address opens: its own `/widget/<name>`, or someone else's tile at
 * `/shared/<owner>/<name>` when it was opened from the board (`@owner/name`).
 */
export function boardSheetOf(path: string): string | null {
  const own = WIDGET_ROUTE.exec(path)?.[1];
  if (own) return own;
  const shared = SHARED_WIDGET_ROUTE.exec(path);
  return shared && sharedSheetOverBoard() ? `@${shared[1]}/${shared[2]}` : null;
}

/**
 * Closes the sheet: back over the entry its opening pushed, else (it was opened by a link) to the
 * page under it, in place. A second close before the browser went back does nothing.
 */
let closing = false;
export function closeSheet(under: '/' | '/shared'): void {
  if (closing) return;
  if (pushedEntry(SHEET_ENTRY)) {
    closing = true;
    window.addEventListener('popstate', () => (closing = false), { once: true });
    window.history.back();
  } else navigate(under, { replace: true, scroll: false });
}
