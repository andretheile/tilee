// The person's public page, as the board arranges it: which of their tiles some visitor of it could see, and the order that
// it has while it has none of its own.

import type { Shares } from '../server/index.ts';
import { boardOrderForPage, compactLayout, parseWidgetRef, type PinnedEntry, type PinnedTile } from '../shared/index.ts';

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
