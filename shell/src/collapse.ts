// Which tiles are folded into their title bars: a set of tiles, kept
// in this browser for this account, never sent to the hub or written into board.json. Each tile
// folds and unfolds by itself; "Collapse all" and "Expand all" set every tile.
//
// What the browser keeps names nobody (as the mark of the first chat does): the key holds a hash
// of the account, and the list hashes of the account with each tile's name, so that neither the
// person's handle nor another person's, in a shared tile's `@owner/name`, is in the storage.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { accountMark, keptMarks } from './marks.ts';

const store = keptMarks('tilee.collapsed');

const tileMark = (account: string, name: string): string => accountMark(`${account}\n${name}`);

interface CollapsedTiles {
  /** Whether this tile is folded into its title bar. */
  isCollapsed: (name: string) => boolean;
  /** Folds an open tile, opens a folded one. */
  toggle: (name: string) => void;
  /** Whether every tile of `names` is folded (and there is at least one). */
  allCollapsed: boolean;
  /** "Collapse all" (true) or "Expand all" (false). */
  setAll: (collapsed: boolean) => void;
}

/**
 * `names` are the tiles that exist: the board's, their sub-tiles and the Now zone's. A tile that is no
 * longer among them is dropped from what is kept, unless `prune` is false (a published view, which may
 * lack tiles of the draft).
 */
export function useCollapsedTiles(account: string, names: readonly string[], prune: boolean): CollapsedTiles {
  const namesKey = names.join('\n');
  // Each tile's mark, by name.
  const marks = useMemo(() => new Map(namesKey.split('\n').filter(Boolean).map((name) => [name, tileMark(account, name)])), [account, namesKey]);
  const [kept, setKept] = useState<ReadonlySet<string>>(() => store.read(account));

  // Whatever changes is kept under this account's key.
  useEffect(() => {
    store.write(account, [...kept]);
  }, [account, kept]);

  useEffect(() => {
    if (!prune) return;
    const known = new Set(marks.values());
    setKept((prev) => {
      const next = new Set([...prev].filter((mark) => known.has(mark)));
      return next.size === prev.size ? prev : next;
    });
  }, [marks, prune]);

  const markOf = useCallback((name: string) => marks.get(name) ?? tileMark(account, name), [marks, account]);

  const toggle = useCallback(
    (name: string) => {
      const mark = markOf(name);
      setKept((prev) => {
        const next = new Set(prev);
        if (next.has(mark)) next.delete(mark);
        else next.add(mark);
        return next;
      });
    },
    [markOf],
  );

  const setAll = useCallback((value: boolean) => setKept(value ? new Set(marks.values()) : new Set()), [marks]);
  const isCollapsed = useCallback((name: string) => kept.has(markOf(name)), [kept, markOf]);
  const allCollapsed = marks.size > 0 && [...marks.values()].every((mark) => kept.has(mark));
  return { isCollapsed, toggle, allCollapsed, setAll };
}
