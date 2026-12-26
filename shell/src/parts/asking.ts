// The tiles on the open page whose strip asks for the key their script misses (Tile.tsx). The notices
// leave these out: the tile says it, with the button that helps. A tile that is collapsed, in a folder
// or on another page asks nothing here, and the notices say it.

import { useEffect, useSyncExternalStore } from 'react';

/** By tile, how many of its drawings ask: an opened tile is drawn at rest and in its sheet. */
const counts = new Map<string, number>();
const listeners = new Set<() => void>();
let asking: ReadonlySet<string> = new Set();

function count(widget: string, by: 1 | -1): void {
  const n = (counts.get(widget) ?? 0) + by;
  if (n > 0) counts.set(widget, n);
  else counts.delete(widget);
  asking = new Set(counts.keys());
  for (const listener of listeners) listener();
}

/** Says, while `asks` holds and the tile is drawn, that its strip asks for a key. */
export function useAsksForKey(widget: string, asks: boolean): void {
  useEffect(() => {
    if (!asks) return;
    count(widget, 1);
    return () => count(widget, -1);
  }, [widget, asks]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The tiles that ask for a key by themselves on the open page. */
export function useAskingTiles(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => asking);
}
