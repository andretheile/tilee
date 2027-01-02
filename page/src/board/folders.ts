// What arranging does to a board with folders: a folder's tiles changed on its own grid, a tile put
// into a folder or taken out of one, a folder made from a tile, named, given a cover tile or
// dissolved, and a tile taken off the board, on its own or out of its folder. A folder left without a
// tile goes; a cover tile that leaves takes the folder's `cover` with it (normalizePinnedEntry), and
// a folder that would be left without a name keeps the one it had (withNames). An entry's place on a
// phone (`phone`) belongs to its column: a tile that goes into a folder or out of one leaves it behind
// and comes at the end of its new column; a folder made from a tile takes the tile's. A tile's collapse
// (`collapsed`) is the tile's own: it goes with the tile into a folder and out of one.

import type { BoardResponse } from '../server/index.ts';
import { folderByKey, folderName, folderTiles, isFolder, tileReach, WIDGET_NAME_PATTERN, type PinnedEntry, type PinnedFolder, type PinnedTile } from '../shared/index.ts';
import { firstFree, place } from './layout.ts';
import { withoutGaps } from './stack.ts';
import { checkFolderName } from '../rules/board-rules.ts';

/** `phone` of an entry as it is written: kept when it has one. */
function phoneOf(entry: { phone?: number }): { phone?: number } {
  return entry.phone !== undefined ? { phone: entry.phone } : {};
}

/** `collapsed` of a tile as it is written: kept when it has one. */
function collapsedOf(tile: { collapsed?: boolean }): { collapsed?: boolean } {
  return tile.collapsed !== undefined ? { collapsed: tile.collapsed } : {};
}

/** An entry as it is written: a tile's five fields, its `phone` and `collapsed`; a folder's key, name, cover, place, `phone` and tiles. */
export function normalizePinnedEntry(entry: PinnedEntry): PinnedEntry {
  if (!isFolder(entry)) return { widget: entry.widget, x: entry.x, y: entry.y, w: entry.w, h: entry.h, ...phoneOf(entry), ...collapsedOf(entry) };
  const title = entry.groupTitle?.trim();
  const subTiles = entry.subTiles.map((sub) => ({ widget: sub.widget, x: sub.x, y: sub.y, w: sub.w, h: sub.h, ...phoneOf(sub), ...collapsedOf(sub) }));
  const cover = entry.cover !== undefined && subTiles.some((t) => t.widget === entry.cover) ? entry.cover : undefined;
  return {
    folder: entry.folder,
    ...(title ? { groupTitle: title } : {}),
    ...(cover !== undefined ? { cover } : {}),
    x: entry.x,
    y: entry.y,
    w: entry.w,
    h: entry.h,
    ...phoneOf(entry),
    subTiles,
  };
}

/** Both say the same of every entry, whoever wrote them. */
export const isSameLayout = (a: readonly PinnedEntry[], b: readonly PinnedEntry[]): boolean => JSON.stringify(a.map(normalizePinnedEntry)) === JSON.stringify(b.map(normalizePinnedEntry));

/** The board without the tiles that are for its owner alone, on the grid or in a folder: for a wall, which anybody reads. */
export function withoutOwnersTiles(board: BoardResponse): BoardResponse {
  const kept = Object.keys(board.widgets).filter((name) => tileReach(board.widgets[name]!.manifest) === 'owner');
  if (kept.length === 0) return board;
  return {
    ...board,
    widgets: Object.fromEntries(Object.entries(board.widgets).filter(([name]) => !kept.includes(name))),
    board: { ...board.board, pinned: kept.reduce<PinnedEntry[]>(withoutTile, board.board.pinned) },
  };
}

/** A folder made from a tile stands where the tile stood, at this size. */
const NEW_FOLDER_SIZE = { w: 3, h: 3 };

/** The board with folder `key`'s tiles replaced by `tiles` (its own grid); without a tile it goes. */
export function withFolderTiles(layout: readonly PinnedEntry[], key: string, tiles: readonly PinnedEntry[]): PinnedEntry[] {
  const subTiles: PinnedTile[] = tiles.filter((t): t is PinnedTile => !isFolder(t));
  return layout.flatMap((entry) => {
    if (!isFolder(entry) || entry.folder !== key) return [entry];
    return subTiles.length > 0 ? [normalizePinnedEntry({ ...entry, subTiles })] : [];
  });
}

/** The size of a tile that says none. */
const TILE_SIZE = { w: 4, h: 3 };

/** The board, or the page, with a tile of `widget` at the first free place, at its own size. */
export function withTile<Entry extends PinnedEntry>(layout: readonly Entry[], widget: string, size: { w: number; h: number } = TILE_SIZE): (Entry | PinnedTile)[] {
  return [...layout, { widget, ...firstFree(layout, size) }];
}

/** The board with a tile of `widget` put into folder `key`, at the first free spot of its grid, collapsed or open as `collapsed` says. */
export function addToFolder(layout: readonly PinnedEntry[], key: string, widget: string, size: { w: number; h: number } = TILE_SIZE, collapsed: { collapsed?: boolean } = {}): PinnedEntry[] {
  return layout.map((entry) => {
    if (!isFolder(entry) || entry.folder !== key) return entry;
    return normalizePinnedEntry({ ...entry, subTiles: [...entry.subTiles, { widget, ...firstFree(entry.subTiles, size), ...collapsed }] });
  });
}

/** The board without the tile of `widget`, on its own or in a folder. */
export function withoutTile(layout: readonly PinnedEntry[], widget: string): PinnedEntry[] {
  return layout.flatMap((entry) => {
    if (!isFolder(entry)) return entry.widget === widget ? [] : [entry];
    if (!entry.subTiles.some((t) => t.widget === widget)) return [entry];
    const subTiles = entry.subTiles.filter((t) => t.widget !== widget);
    return subTiles.length > 0 ? [normalizePinnedEntry({ ...entry, subTiles })] : [];
  });
}

/**
 * The board with the tile of `widget`, taken off it since `before`, back where it stood there: `before`
 * itself, when nothing else changed since. Else at its old place and size, in its folder when it was in
 * one, with the cover it was; whatever came to stand there meanwhile moves down. A folder that went with its last tile comes back with it; one that was
 * dissolved meanwhile does not, and the tile goes to the first free place of the board. Null when
 * `before` has no such tile, or it is on the board again.
 */
export function putBackAt(layout: readonly PinnedEntry[], before: readonly PinnedEntry[], widget: string): PinnedEntry[] | null {
  const tile = tileOf(before, widget);
  if (!tile || tileOf(layout, widget)) return null;
  const since = withoutTile(before, widget);
  if (isSameLayout(layout, since) || isSameLayout(layout, withoutGaps(since))) return [...before];
  /** `entry` in the list again, at the turn and the place it had. */
  const back = (entries: readonly PinnedEntry[], entry: PinnedEntry, turn: number) => {
    const next = [...entries];
    next.splice(Math.min(turn, next.length), 0, entry);
    return place(next, next.indexOf(entry), entry);
  };
  const was = before.find((entry) => isFolder(entry) && entry.subTiles.includes(tile));
  if (!was || !isFolder(was)) return back(layout, tile, before.indexOf(tile));
  const now = folderByKey(layout, was.folder);
  if (!now) {
    if (was.subTiles.length === 1) return back(layout, was, before.indexOf(was));
    return [...layout, { ...tile, ...firstFree(layout, tile) }];
  }
  const inside = withFolderTiles(layout, was.folder, back(now.subTiles, tile, was.subTiles.indexOf(tile)));
  if (was.cover !== widget || now.cover !== undefined) return inside;
  // Its cover again, and only named after it when it had no name of its own.
  return withFolder(inside, was.folder, ({ groupTitle, ...folder }) => ({ ...folder, cover: widget, ...(was.groupTitle ? { groupTitle: groupTitle ?? was.groupTitle } : {}) }));
}

/** The tile of `widget` where it is now, on the board or in a folder: its size is what it keeps. */
function tileOf(layout: readonly PinnedEntry[], widget: string): PinnedTile | null {
  for (const entry of layout) {
    if (!isFolder(entry)) {
      if (entry.widget === widget) return entry;
    } else {
      const found = entry.subTiles.find((t) => t.widget === widget);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The board with the tile of `widget` moved into folder `key`, from the board or from another
 * folder: at the first free spot of the folder's grid, at its own size. Null when there is no such
 * tile or folder, or the tile is in that folder already.
 */
export function moveIntoFolder(layout: readonly PinnedEntry[], widget: string, key: string): PinnedEntry[] | null {
  const tile = tileOf(layout, widget);
  const target = folderByKey(layout, key);
  if (!tile || !target || target.subTiles.some((t) => t.widget === widget)) return null;
  return addToFolder(withoutTile(layout, widget), key, widget, { w: tile.w, h: tile.h }, collapsedOf(tile));
}

/** The board with the tile of `widget` out of its folder, on the board at its first free spot, at its size; the last tile out takes the folder with it. */
export function takeOutOfFolder(layout: readonly PinnedEntry[], widget: string): PinnedEntry[] | null {
  const tile = tileOf(layout, widget);
  if (!tile || !layout.some((entry) => isFolder(entry) && entry.subTiles.includes(tile))) return null;
  const without = withoutTile(layout, widget);
  return [...without, { widget, ...firstFree(without, { w: tile.w, h: tile.h }), ...collapsedOf(tile) }];
}

/**
 * A folder's key made from its name: lower case, umlauts and ß written out, other accents dropped,
 * every other run of characters a hyphen, at most 40 characters, the pattern of a tile's name. It is
 * none of `taken` (the board's folders and every widget of the account, except `own`, the tile the
 * folder is made with, which may give the folder its name): `-2`, `-3`, … make it so.
 */
export function folderKeyFor(name: string, taken: ReadonlySet<string>, own: string | null = null): string {
  const written = name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = written.slice(0, 40).replace(/-+$/, '') || 'folder';
  const free = (key: string) => WIDGET_NAME_PATTERN.test(key) && (key === own || !taken.has(key));
  if (free(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const key = `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (free(key)) return key;
  }
}

/**
 * The board with the tile of `widget` (on the board) made into folder `key` named `name`: the folder
 * stands where the tile stood, 3 by 3, pushing what it would cover down, and holds the tile at its
 * size; its cover is the page's.
 */
export function newFolderWith(layout: readonly PinnedEntry[], widget: string, key: string, name: string): PinnedEntry[] | null {
  const index = layout.findIndex((entry) => !isFolder(entry) && entry.widget === widget);
  const tile = layout[index];
  if (!tile || isFolder(tile)) return null;
  const folder: PinnedFolder = {
    folder: key,
    groupTitle: name,
    x: tile.x,
    y: tile.y,
    ...NEW_FOLDER_SIZE,
    ...(tile.phone !== undefined ? { phone: tile.phone } : {}),
    subTiles: [{ widget, x: 0, y: 0, w: tile.w, h: tile.h, ...collapsedOf(tile) }],
  };
  const next = [...layout];
  next[index] = folder;
  return place(next, index, { x: tile.x, y: tile.y, ...NEW_FOLDER_SIZE });
}

/**
 * The board with a new folder named `name` that holds tiles that others share with the person, at the
 * board's first free spot; one that stood elsewhere on the board moves into it.
 */
export function newFolderOf(board: BoardResponse, tiles: readonly { ref: string; size: { w: number; h: number } }[], name: string): PinnedEntry[] {
  const { pinned } = board.board;
  const key = folderKeyFor(name, new Set([...Object.keys(board.widgets), ...pinned.filter(isFolder).map((folder) => folder.folder)]));
  const next = tiles.reduce<PinnedEntry[]>((layout, { ref }) => withoutTile(layout, ref), [...pinned]);
  const subTiles: PinnedTile[] = [];
  for (const { ref, size } of tiles) subTiles.push({ widget: ref, ...firstFree(subTiles, size) });
  return [...next, { folder: key, groupTitle: name, ...firstFree(next, NEW_FOLDER_SIZE), subTiles }];
}

/** The board with folder `key` changed by `change`; the same board when there is no such folder. */
function withFolder(layout: readonly PinnedEntry[], key: string, change: (folder: PinnedFolder) => PinnedFolder): PinnedEntry[] {
  return layout.map((entry) => (isFolder(entry) && entry.folder === key ? normalizePinnedEntry(change(entry)) : entry));
}

/** The folder's cover is the tile of `widget`; null: the page makes it, which needs the folder to have a name. */
export function withCover(layout: readonly PinnedEntry[], key: string, widget: string | null): PinnedEntry[] | null {
  const folder = folderByKey(layout, key);
  if (!folder) return null;
  if (widget === null) return folder.groupTitle ? withFolder(layout, key, ({ cover: _, ...rest }) => rest) : null;
  if (!folder.subTiles.some((t) => t.widget === widget)) return null;
  return withFolder(layout, key, (f) => ({ ...f, cover: widget }));
}

/** The folder's name is `name`; an empty one takes the name away, which needs a cover tile to stand in. */
export function renamed(layout: readonly PinnedEntry[], key: string, name: string): PinnedEntry[] | null {
  const folder = folderByKey(layout, key);
  if (!folder) return null;
  const trimmed = name.trim();
  if (trimmed === '') return folder.cover !== undefined ? withFolder(layout, key, ({ groupTitle: _, ...rest }) => rest) : null;
  const checked = checkFolderName(trimmed);
  return checked === null ? null : withFolder(layout, key, (f) => ({ ...f, groupTitle: checked }));
}

/** The board without folder `key`, its tiles on the board at free spots in their order (folderTiles), each at its size. */
export function dissolved(layout: readonly PinnedEntry[], key: string): PinnedEntry[] | null {
  const folder = folderByKey(layout, key);
  if (!folder) return null;
  const next: PinnedEntry[] = layout.filter((entry) => entry !== folder);
  for (const tile of folderTiles(folder)) next.push({ widget: tile.widget, ...firstFree(next, { w: tile.w, h: tile.h }), ...collapsedOf(tile) });
  return next;
}

/**
 * The board with every folder that a change left without a name and a cover named as it was before
 * (its cover tile left, and that tile's title was its name): the board's check reads no folder without either.
 */
export function withNames(before: readonly PinnedEntry[], after: readonly PinnedEntry[], titleOf: (widget: string) => string | undefined): PinnedEntry[] {
  return after.map((entry) => {
    if (!isFolder(entry) || entry.groupTitle || entry.cover !== undefined) return entry;
    const was = folderByKey(before, entry.folder);
    const name = checkFolderName(was ? folderName(was, titleOf) : entry.folder) ?? entry.folder;
    return normalizePinnedEntry({ ...entry, groupTitle: name });
  });
}

/**
 * The board with the person's choice on the tile of `widget`, on its own or in a folder: collapsed
 * (true) or open (false), or none (null), when the choice is what the tile is by itself. Nothing else changes.
 */
export function withCollapsed(layout: readonly PinnedEntry[], widget: string, collapsed: boolean | null): PinnedEntry[] {
  const chosen = <T extends PinnedTile>(tile: T): T => {
    if (collapsed !== null) return { ...tile, collapsed };
    const { collapsed: _, ...rest } = tile;
    return rest as T;
  };
  return layout.map((entry) => {
    if (!isFolder(entry)) return entry.widget === widget ? chosen(entry) : entry;
    if (!entry.subTiles.some((t) => t.widget === widget)) return entry;
    return { ...entry, subTiles: entry.subTiles.map((t) => (t.widget === widget ? chosen(t) : t)) };
  });
}
