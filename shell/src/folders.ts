// What arranging does to a board with folders: a folder's tiles changed on its own grid, a tile put
// into a folder, and a tile taken off the board, on its own or out of its folder. A folder left
// without a tile goes; a cover tile that leaves takes the folder's `cover` with it (normalizePinnedEntry).

import { isFolder, normalizePinnedEntry, type PinnedEntry, type PinnedTile } from '@tilee/hub/shared';
import { firstFree } from './layout.ts';

/** The board with folder `key`'s tiles replaced by `tiles` (its own grid); without a tile it goes. */
export function withFolderTiles(layout: readonly PinnedEntry[], key: string, tiles: readonly PinnedEntry[]): PinnedEntry[] {
  const subTiles: PinnedTile[] = tiles.filter((t): t is PinnedTile => !isFolder(t)).map(({ widget, x, y, w, h }) => ({ widget, x, y, w, h }));
  return layout.flatMap((entry) => {
    if (!isFolder(entry) || entry.folder !== key) return [entry];
    return subTiles.length > 0 ? [normalizePinnedEntry({ ...entry, subTiles })] : [];
  });
}

/** The board with a tile of `widget` put into folder `key`, at the first free spot of its grid. */
export function addToFolder(layout: readonly PinnedEntry[], key: string, widget: string, size: { w: number; h: number }): PinnedEntry[] {
  return layout.map((entry) => {
    if (!isFolder(entry) || entry.folder !== key) return entry;
    return normalizePinnedEntry({ ...entry, subTiles: [...entry.subTiles, { widget, ...firstFree(entry.subTiles, size) }] });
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
