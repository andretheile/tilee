// The order the entries of the board stand in the page's document, which is not where they show: that comes from CSS alone.

import { useEffect, useRef } from 'react';
import { entryKey, type PinnedEntry } from '../shared/index.ts';

/** Each entry with a key that stays its own when the entry moves. */
export function keyed<T extends PinnedEntry>(entries: readonly T[]): { key: string; entry: T; order: number }[] {
  const seen = new Map<string, number>();
  return entries.map((entry, order) => {
    const name = entryKey(entry);
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return { key: `${name}#${n}`, entry, order };
  });
}

/**
 * The order the entries stand in the page's document, which the Tab key follows: `places` (their keys
 * from the first place to the last) as they are when the grid is first drawn. From then on none changes
 * its turn, as moving an iframe in the DOM reloads it: where an entry shows comes from CSS alone (grid
 * placement, or `order`). One that comes later goes in after the one before it by place, which moves no
 * other; the next load of the board takes the places anew.
 */
export function useStandingOrder(places: readonly string[]): (key: string) => number {
  const standing = useRef<readonly string[]>([]);
  const here = new Set(places);
  const order = standing.current.filter((key) => here.has(key));
  const known = new Set(order);
  places.forEach((key, i) => {
    if (known.has(key)) return;
    order.splice(i === 0 ? 0 : order.indexOf(places[i - 1]!) + 1, 0, key);
    known.add(key);
  });
  useEffect(() => {
    standing.current = order;
  });
  const turns = new Map(order.map((key, turn) => [key, turn]));
  return (key) => turns.get(key) ?? 0;
}
