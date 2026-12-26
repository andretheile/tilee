// The person's public page, as the board arranges it: which of their tiles some visitor of it could see, and the order that
// it has while it has none of its own.

import type { Shares } from '../server/index.ts';
import { folderTiles, GRID_COLUMNS, isFolder, parseWidgetRef, type PinnedEntry, type PinnedTile } from '../shared/index.ts';
import { compactLayout } from './stack.ts';

/**
 * The page's order when it has none of its own: the board's entries from the top, row by row, a
 * folder's tiles in a row where the folder stands, its cover tile first (folderTiles). The page has
 * no folders: there a tile of a folder is a tile of its own, at its own size, put where its folder is
 * (moved left as far as it must to fit). Five fields each; the order of the result is the order to lay
 * out in (compactLayout with `sorted`), never to be sorted again.
 */
function boardOrderForPage(pinned: readonly PinnedEntry[]): PinnedTile[] {
  const byPlace = <T extends { x: number; y: number }>(a: T, b: T) => a.y - b.y || a.x - b.x;
  const out: PinnedTile[] = [];
  for (const entry of [...pinned].sort(byPlace)) {
    if (!isFolder(entry)) {
      out.push({ widget: entry.widget, x: entry.x, y: entry.y, w: entry.w, h: entry.h });
      continue;
    }
    for (const sub of folderTiles(entry)) {
      const w = Math.min(Math.max(sub.w, 1), GRID_COLUMNS);
      out.push({ widget: sub.widget, x: Math.min(entry.x, GRID_COLUMNS - w), y: entry.y, w, h: sub.h });
    }
  }
  return out;
}

/** A tile that some visitor of the page could see: on the page, shared with everyone, or with a list. */
export function reachesPage(shares: Shares | null, name: string): boolean {
  const audience = shares?.widgets[name];
  return Boolean(audience && (audience.page || audience.instance || audience.persons?.length || audience.lists.length > 0));
}

/**
 * The page's order when it has none of its own: the board's tiles of
 * the user's own widgets that some visitor of the page could see, as such a visitor sees them: moved
 * up, each a tile of five fields, a folder's tiles in a row where the folder stands (the page has no folders).
 */
export function defaultPageOrder(pinned: readonly PinnedEntry[], shares: Shares | null): PinnedTile[] {
  const order = boardOrderForPage(pinned).filter((entry) => !parseWidgetRef(entry.widget));
  return compactLayout(order, new Set(order.filter((entry) => reachesPage(shares, entry.widget)).map((entry) => entry.widget)), [], true);
}
