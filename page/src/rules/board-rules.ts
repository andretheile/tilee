// A board as board.json has it: its tiles and folders, and the names they may have.

/** A widget's name: `widgets/<name>/` in the workspace. */
export const WIDGET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Whose a widget is in a reference to it: a handle, with the server behind it for somebody on another one (addresses.ts). */
export const OWNER_PATTERN = /[a-z0-9][a-z0-9_-]{0,39}(?:@[a-z0-9_.-]{1,253}(?::[1-9][0-9]{0,4})?)?/;
/** A widget someone else shares, as it appears in board.json: `@<owner>/<widget name>`. */
export const WIDGET_REF_PATTERN = new RegExp(`^@(${OWNER_PATTERN.source})\\/([a-z0-9][a-z0-9-]{0,39})$`);

/** Whose the tile in such a reference is and what it is called there; null for a name of one's own, or no name at all. */
export function parseWidgetRef(value: string): { owner: string; name: string } | null {
  const match = WIDGET_REF_PATTERN.exec(value);
  return match ? { owner: match[1] ?? '', name: match[2] ?? '' } : null;
}

/** Whether the owner in a reference is on another server: they are named by their full address then. */
export const isFarOwner = (owner: string): boolean => owner.includes('@');

export function widgetRef(owner: string, name: string): string {
  return `@${owner}/${name}`;
}

export const GRID_COLUMNS = 12;
/** The height of a row, in pixels. */
export const GRID_ROW_HEIGHT = 88;
/** The longest name of a folder (`groupTitle`). */
export const GROUP_TITLE_MAX = 60;

/** A folder's name as it is kept: trimmed; null when it is no name (empty, or longer than 60 characters). */
export function checkFolderName(name: string): string | null {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= GROUP_TITLE_MAX ? trimmed : null;
}

/** A tile: on the board, in a folder (on the folder's own grid) and on the page alike. */
export interface PinnedTile {
  widget: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Its place in the column on a phone, on the board and in a folder (phoneOrder); never on the page. */
  phone?: number;
  /**
   * On the board and in a folder, never on the page: true, the person collapsed it to its bar, also
   * while it has something to show; false, the person opened it, also while its page says it is empty;
   * none, it is collapsed exactly while its page says it is empty (`body.is-empty`).
   */
  collapsed?: boolean;
}

/**
 * A folder: a named set of tiles that is one cover on the board. `folder` is its key (the pattern of
 * a widget's name), fixed for its life, which names its address (`/folder/<key>`) and its chat; equal
 * to a tile's name only when that tile is in this folder. `groupTitle` is its name; without one, its
 * cover tile's title stands in, and without that its key. `cover` names one of its tiles, whose cover
 * is the folder's; without it the page makes the cover from the folder's tiles. A folder holds at
 * least one tile, and no folder.
 */
export interface PinnedFolder {
  folder: string;
  groupTitle?: string;
  cover?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Its place in the board's column on a phone (phoneOrder). */
  phone?: number;
  subTiles: PinnedTile[];
}

/** An entry of `pinned`: a tile or a folder. */
export type PinnedEntry = PinnedTile | PinnedFolder;

export function isFolder(entry: PinnedEntry): entry is PinnedFolder {
  return 'folder' in entry;
}

/** Every widget name or `@owner/name` reference a list of entries names, the tiles of its folders included. */
export function allPinnedWidgets(entries: readonly PinnedEntry[]): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    if (isFolder(entry)) for (const sub of entry.subTiles) out.push(sub.widget);
    else out.push(entry.widget);
  }
  return out;
}

export function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** What names an entry among the board's entries: a tile's widget, or `folder:<key>`. */
export function entryKey(entry: PinnedEntry): string {
  return isFolder(entry) ? `folder:${entry.folder}` : entry.widget;
}

/** Whether `widget` is on the board, on its own or in a folder. */
export function hasPinnedWidget(pinned: readonly PinnedEntry[], widget: string): boolean {
  return pinned.some((entry) => (isFolder(entry) ? entry.subTiles.some((sub) => sub.widget === widget) : entry.widget === widget));
}

/** The folder `widget` is in; null for a tile on its own or one not on the board. */
export function folderOf(pinned: readonly PinnedEntry[], widget: string): PinnedFolder | null {
  for (const entry of pinned) if (isFolder(entry) && entry.subTiles.some((sub) => sub.widget === widget)) return entry;
  return null;
}

/** The folder of key `key`; null when the board has none. */
export function folderByKey(pinned: readonly PinnedEntry[], key: string): PinnedFolder | null {
  for (const entry of pinned) if (isFolder(entry) && entry.folder === key) return entry;
  return null;
}

/** A folder's name: its `groupTitle`, else its cover tile's title, else its key. */
export function folderName(folder: PinnedFolder, titleOf: (widget: string) => string | undefined): string {
  return folder.groupTitle?.trim() || (folder.cover !== undefined ? titleOf(folder.cover) : undefined) || folder.folder;
}

/**
 * A folder's tiles in the order a person reads them: its cover tile first, then the rest by row, then
 * column, of its own grid.
 */
export function folderTiles(folder: PinnedFolder): PinnedTile[] {
  const byPlace = (a: PinnedTile, b: PinnedTile) => a.y - b.y || a.x - b.x;
  const sorted = [...folder.subTiles].sort(byPlace);
  const cover = sorted.find((t) => t.widget === folder.cover);
  return cover ? [cover, ...sorted.filter((t) => t !== cover)] : sorted;
}

/**
 * The order of entries in one column on a narrow screen (the board's, or a folder's own): those with
 * `phone` by it, then the rest from the top, row by row, as the grid has them. A board nobody ordered
 * on a phone has no `phone` at all and keeps the grid's order; a tile pinned since, without one, comes
 * at the end. Two with the same number stand in the grid's order.
 */
export function phoneOrder<T extends { x: number; y: number; phone?: number }>(entries: readonly T[]): T[] {
  const byPlace = (a: T, b: T) => a.y - b.y || a.x - b.x;
  const numbered = entries.filter((e) => e.phone !== undefined).sort((a, b) => a.phone! - b.phone! || byPlace(a, b));
  return [...numbered, ...entries.filter((e) => e.phone === undefined).sort(byPlace)];
}
