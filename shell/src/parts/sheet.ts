// Opening a tile: at rest a tile is its cover, and its title opens it as a sheet over the page it is
// on, at the tile's own address: `/widget/<name>` for one of the person's own, `/shared/<owner>/<name>`
// for someone else's. Opening pushes a history entry, so that the browser's Back (and a phone's back
// gesture) closes the sheet; a link to the address opens the sheet over the board, or, for someone
// else's tile, over Shared with me.
//
// A folder opens at `/folder/<key>`, a page of its own in place of the board's tiles, and a tile in it
// opens over it at `/folder/<key>/<name>`, someone else's at `/folder/<key>/@<owner>/<name>` (no
// widget's name starts with `@`). Each opening pushes an entry: Back closes the sheet, then the folder.
//
// A tile in a folder opened from its line in Today has the same address and lies over the board
// (`fromBoard` in its history entry, which a reload keeps): closing it leaves the person where
// they were. The address opened by a link still has the folder under it.
//
// An opened tile may be as large as the window: `?full` after any of these addresses. Changing its
// size changes the address in place, so that Back closes the tile from either size and a reload or a
// link keeps the size. `?graph` is the same for the graph of its notes, which stands in its place.

import type { BoardResponse } from '../server/index.ts';
import { folderOf, OWNER_PATTERN, parseWidgetRef, type PinnedEntry } from '../shared/index.ts';
import { navigate, pushedEntry, replaceSearch, searchWith } from './hooks.ts';
import { wall } from './wall.ts';

export const WIDGET_ROUTE = /^\/widget\/([a-z0-9][a-z0-9-]{0,39})\/?$/;
export const SHARED_WIDGET_ROUTE = new RegExp(`^/shared/(${OWNER_PATTERN.source})/([a-z0-9][a-z0-9-]{0,39})/?$`);
/** A folder, and a tile opened in it: one of the person's own, or someone else's. */
const FOLDER_ROUTE = new RegExp(`^/folder/([a-z0-9][a-z0-9-]{0,39})(?:/(?:([a-z0-9][a-z0-9-]{0,39})|@(${OWNER_PATTERN.source})/([a-z0-9][a-z0-9-]{0,39})))?/?$`);

/** The marker of the history entry an opened folder pushed. */
const FOLDER_ENTRY = 'folder';

/** The marker of the history entry an opened sheet pushed. */
const SHEET_ENTRY = 'sheet';
/** Kept with that entry when someone else's tile was opened from the board: the sheet lies over the board. */
const OVER_BOARD = 'overBoard';
/** Kept with the entry of a folder's tile that was opened from the board itself: no folder's page under it. */
const FROM_BOARD = 'fromBoard';

/**
 * Where a tile opens: one of the person's own by its name, someone else's (`@owner/name`) by both; a
 * tile of a folder in the folder, by the folder's key and its name.
 */
export function tileAddress(name: string, folder: string | null = null): string {
  if (folder !== null) return `/folder/${folder}/${name}`;
  const ref = parseWidgetRef(name);
  return ref ? `/shared/${ref.owner}/${ref.name}` : `/widget/${name}`;
}

/** The query of an opened tile as large as the window. */
const FULL_SEARCH = '?full';

/** Whether the address's query makes the opened tile as large as the window. */
export function isFullSearch(search: string): boolean {
  return new URLSearchParams(search).has('full');
}

/** Whether an opened tile can have the graph in its place here: one of the person's own, on their own board. `acting`: for one of their page accounts. */
export const graphHere = (board: BoardResponse, acting: boolean): boolean => !wall && (board.view ?? 'draft') === 'draft' && !acting;

/** Whether the address's query shows the graph in this opened tile's place: its notes, and what the assistants know. */
export const graphShown = (search: string, board: BoardResponse, acting: boolean, name: string): boolean =>
  new URLSearchParams(search).has('graph') && graphHere(board, acting) && !name.startsWith('@') && (board.widgets[name]?.manifest.kind ?? 'widget') === 'widget';

/** The graph in the opened tile's place, or the tile again, in place. */
export function setSheetGraph(graph: boolean): void {
  replaceSearch(searchWith('graph', graph ? '' : null));
}

/** The opened tile as large as the window, or at its normal size again, in place. */
export function setSheetFull(full: boolean): void {
  replaceSearch(searchWith('full', full ? '' : null));
}

/**
 * Opens a tile's sheet over the page it is on: the board (or the folder `folder` of it), or Shared
 * with me; `full`: as large as the window.
 */
export function openTile(name: string, over: 'board' | 'shared', folder: string | null = null, full = false): void {
  navigate(`${tileAddress(name, folder)}${full ? FULL_SEARCH : ''}`, { state: { [SHEET_ENTRY]: true, ...(over === 'board' ? { [OVER_BOARD]: true } : {}) }, scroll: false });
}

/**
 * Another tile of the same page in the opened one's place, where a press beside the sheet can reach it
 * (looks.ts, `list`): in the same history entry, so that Back closes the sheet.
 */
export function openInstead(name: string, folder: string | null): void {
  const state: unknown = window.history.state;
  navigate(tileAddress(name, folder), { replace: true, state: { ...(typeof state === 'object' ? state : null), [OVER_BOARD]: true }, scroll: false });
}

/**
 * Opens a tile of the board where it is: over its folder's page for a tile in one (two entries: Back
 * closes the sheet, then the folder), else over the board. From the notices, anywhere outside the folder.
 */
export function openOnBoard(pinned: readonly PinnedEntry[], widget: string): void {
  const folder = folderOf(pinned, widget);
  if (folder) openFolder(folder.folder);
  openTile(widget, 'board', folder?.folder ?? null);
}

/** Opens a tile from its line in Today, over the board also when it sits in a folder: one entry, so that closing it, and Back, lead to the board. */
export function openFromToday(pinned: readonly PinnedEntry[], widget: string): void {
  const folder = folderOf(pinned, widget)?.folder ?? null;
  if (folder === null) return openTile(widget, 'board');
  navigate(tileAddress(widget, folder), { state: { [SHEET_ENTRY]: true, [OVER_BOARD]: true, [FROM_BOARD]: true }, scroll: false });
}

/** Opens a tile from another opened one: one entry, so that closing it, and Back, lead to that one. A folder's page they are both in stays under it. */
export function openFromTile(pinned: readonly PinnedEntry[], widget: string): void {
  const folder = folderOf(pinned, widget)?.folder ?? null;
  if (folder !== null && folderPageOf(window.location.pathname)?.key === folder) openTile(widget, 'board', folder);
  else openFromToday(pinned, widget);
}

/** The page a tile of the board stands on: its folder's, or the board. */
export function boardPathOf(pinned: readonly PinnedEntry[], widget: string): string {
  const folder = folderOf(pinned, widget);
  return folder ? `/folder/${folder.folder}` : '/';
}

/** Opens a folder's page. */
export function openFolder(key: string): void {
  navigate(`/folder/${key}`, { state: { [FOLDER_ENTRY]: true } });
}

/** The folder an address opens, and the tile opened in it (null for the folder alone). */
export function folderOfPath(path: string): { key: string; tile: string | null } | null {
  const match = FOLDER_ROUTE.exec(path);
  if (!match) return null;
  const tile = match[2] ?? (match[3] && match[4] ? `@${match[3]}/${match[4]}` : null);
  return { key: match[1]!, tile };
}

/** The folder whose page the board shows at this address: none under a tile of it opened from the board itself. */
export function folderPageOf(path: string): { key: string; tile: string | null } | null {
  const folder = folderOfPath(path);
  return folder && !(folder.tile !== null && pushedEntry(FROM_BOARD)) ? folder : null;
}

/** What the chat's own entry (a phone) keeps of the entry it is pushed over: what lies under an opened tile. */
export function underSheet(): Record<string, true> {
  return Object.fromEntries([OVER_BOARD, FROM_BOARD].filter(pushedEntry).map((marker) => [marker, true as const]));
}

/**
 * Closes the folder's page: back over the entry its opening pushed, else (it was opened by a link)
 * to the board, in place. A second close before the browser went back does nothing.
 */
let closingFolder = false;
export function closeFolder(): void {
  if (closingFolder) return;
  if (pushedEntry(FOLDER_ENTRY)) {
    closingFolder = true;
    window.addEventListener('popstate', () => (closingFolder = false), { once: true });
    window.history.back();
  } else navigate('/', { replace: true, scroll: false });
}

/** Whether the sheet of someone else's tile at this address lies over the board (else over Shared with me). */
function sharedSheetOverBoard(): boolean {
  return pushedEntry(OVER_BOARD);
}

/**
 * The tile a board's address opens: its own `/widget/<name>`, someone else's tile at
 * `/shared/<owner>/<name>` when it was opened from the board (`@owner/name`), or a tile of a folder.
 */
export function boardSheetOf(path: string): string | null {
  const folder = folderOfPath(path);
  if (folder) return folder.tile;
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
export function closeSheet(under: string): void {
  if (closing) return;
  if (pushedEntry(SHEET_ENTRY)) {
    closing = true;
    window.addEventListener('popstate', () => (closing = false), { once: true });
    window.history.back();
  } else navigate(under, { replace: true, scroll: false });
}
