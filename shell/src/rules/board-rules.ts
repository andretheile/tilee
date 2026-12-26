// A board as board.json has it: its tiles and folders, and the names they may have.

/** A widget's name: `widgets/<name>/` in the workspace. */
export const WIDGET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Whose a widget is in a reference to it: a handle, with the server behind it for somebody on another one (addresses.ts). */
export const OWNER_PATTERN = /[a-z0-9][a-z0-9_-]{0,39}(?:@[a-z0-9_.-]{1,253}(?::[1-9][0-9]{0,4})?)?/;
/** A widget someone else shares, as it appears in board.json: `@<owner>/<widget name>`. */
export const WIDGET_REF_PATTERN = new RegExp(`^@(${OWNER_PATTERN.source})\\/([a-z0-9][a-z0-9-]{0,39})$`);
export const GRID_COLUMNS = 12;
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
