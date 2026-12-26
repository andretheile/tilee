import { useEffect, useRef } from 'react';
import { navigate, usePath } from '../parts/hooks.ts';
import { folderByKey, folderOf, type PinnedEntry, type PinnedFolder } from '../shared/index.ts';
import { tileAddress, WIDGET_ROUTE } from '../parts/sheet.ts';

/**
 * The folder whose page is open, in place of the board's tiles, whose frames go meanwhile. `key`: the one that the address
 * names; `pinned`: the board as it is; `layout`: with what is arranged now.
 */
export function useOpenFolder(key: string | null, pinned: readonly PinnedEntry[], layout: readonly PinnedEntry[]): PinnedFolder | null {
  const folder = key === null ? null : folderByKey(layout, key);
  // An address of a folder the board does not have (any more) is the board's.
  const missing = key !== null && folder === null;
  useEffect(() => {
    if (missing) navigate('/', { replace: true, scroll: false });
  }, [missing]);
  // A tile in a folder opens in its folder: its own address leads there, in place.
  const tile = WIDGET_ROUTE.exec(usePath())?.[1] ?? null;
  const itsFolder = tile === null ? null : (folderOf(pinned, tile)?.folder ?? null);
  useEffect(() => {
    if (tile !== null && itsFolder !== null) navigate(tileAddress(tile, itsFolder), { replace: true, state: window.history.state, scroll: false });
  }, [tile, itsFolder]);
  return folder;
}

/** The focus goes to the folder's name when its page opens, and back to its cover when it closes. */
export function useFolderFocus(shown: string | null): void {
  const before = useRef<string | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = shown;
    if (shown === was) return;
    if (shown !== null) document.querySelector<HTMLElement>('.board-title')?.focus();
    else if (was !== null) document.querySelector<HTMLElement>(`.cell[data-folder="${was}"] .tile-title-button`)?.focus();
  }, [shown]);
}
