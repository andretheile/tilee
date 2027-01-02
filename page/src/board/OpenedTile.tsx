import { useId, type ReactNode } from 'react';
import { TileSheet, useHeldSheet } from './TileSheet.tsx';
import { useSearch } from '../parts/hooks.ts';
import { useHeld } from '../parts/held.ts';
import type { TileMenuEntry } from '../parts/TileMenuPopover.tsx';
import { isFolder, type PinnedEntry } from '../shared/index.ts';
import { closeSheet, graphShown, isFullSearch, openInstead, setSheetFull } from '../parts/sheet.ts';
import { Tile, waitingTiles } from '../tile/index.ts';
import { tileProps, type Drawn } from './drawn.ts';

interface OpenedTileProps {
  /** The tile the address opens; null for none. */
  tile: string | null;
  /** The key of the folder whose page lies under it. */
  folder: string | null;
  /** The entries of the list beside the sheet, one of whose lines may be pressed; null where the board is none. */
  list: readonly PinnedEntry[] | null;
  drawn: Drawn;
  /** Somebody acts for one of their page accounts here. */
  acting: boolean;
  placesOf: (tile: string) => TileMenuEntry[];
  /** The chat goes with the sheet: outside it the page cannot be used while it is open. */
  chat: ReactNode;
}

/** The opened tile, as a sheet over the board, which stays as it is behind it. */
export function OpenedTile({ tile: opened, folder, list, drawn, acting, placesOf, chat }: OpenedTileProps) {
  const tile = useHeldSheet(opened, useHeld(waitingTiles));
  const titleId = useId();
  const search = useSearch();
  // As large as the window (`?full`).
  const full = isFullSearch(search);
  if (!tile) return null;
  const { board } = drawn;
  const manifest = board.widgets[tile]?.manifest;
  const close = () => closeSheet(folder === null ? '/' : `/folder/${folder}`);
  return (
    <TileSheet
      key={tile}
      name={tile}
      open={opened !== null}
      labelledBy={titleId}
      full={full}
      wide={manifest?.kind === 'memory' || manifest?.opens === 'wide' || graphShown(search, board, acting, tile)}
      onLeaveFull={() => setSheetFull(false)}
      onBeside={list ? (x, y) => openLineAt(x, y, list, opened, folder) : undefined}
      onClose={close}
    >
      <Tile
        {...tileProps(drawn, tile)}
        zone="full"
        full={{ on: full, toggle: () => setSheetFull(!full) }}
        onClose={close}
        titleId={titleId}
        // Arranging from an opened tile arranges the page behind it, and taking it off leaves nothing
        // to show: the tile closes first.
        places={placesOf(tile).map((entry) => ({ ...entry, run: () => (close(), entry.run()) }))}
      />
      {opened && chat}
    </TileSheet>
  );
}

/** A press beside the opened tile, on the line of another one in the list: that tile in its place. */
function openLineAt(x: number, y: number, list: readonly PinnedEntry[], opened: string | null, folder: string | null): boolean {
  const at = [...document.querySelectorAll<HTMLElement>('.grid[data-list] .tile[data-line][data-widget]')].find((tile) => {
    const { left, right, top, bottom } = tile.getBoundingClientRect();
    return x >= left && x <= right && y >= top && y < bottom;
  });
  const tile = at?.dataset.widget;
  // A folder with a cover tile is no tile of the page itself.
  if (!tile || !list.some((entry) => !isFolder(entry) && entry.widget === tile)) return false;
  if (tile !== opened) openInstead(tile, folder);
  return true;
}
