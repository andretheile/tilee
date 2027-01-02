// Which tiles are new on the board: the ones that came onto it while the page was open, by whatever way (the gallery, the
// builder, Shared with me, another device). Every answer is compared as it comes: what draws the board (new-tiles.ts) is
// loaded later than the first ones.

import { store } from '../parts/store.ts';
import { whenSignedOut, type BoardResponse } from '../server/index.ts';
import { allPinnedWidgets, hasPinnedWidget, type PinnedEntry } from '../shared/index.ts';

/** What of a board says which tiles are new. */
type Holds = Pick<BoardResponse, 'mode' | 'view'> & { user: string | null; board: { pinned: readonly PinnedEntry[] } };

/**
 * The tiles that are new on `board`: the `known` ones still on it, and those `before` did not have. A
 * tile that moved into a folder or out of one is not new. Another account's board, or the published one
 * beside the draft, is no board to compare with: nothing is new on it.
 */
export function tilesNewOnBoard(before: Holds | null, board: Holds, known: readonly string[]): readonly string[] {
  if (board.mode !== 'server' || !before || before.user !== board.user || (before.view ?? 'draft') !== 'draft' || (board.view ?? 'draft') !== 'draft') return [];
  const came = allPinnedWidgets(board.board.pinned).filter((widget) => !known.includes(widget) && !hasPinnedWidget(before.board.pinned, widget));
  const still = known.filter((widget) => hasPinnedWidget(board.board.pinned, widget));
  return came.length === 0 && still.length === known.length ? known : [...still, ...came];
}

/** The tiles that are marked as new, in the order they came. */
export const newTiles = store<readonly string[]>([]);
whenSignedOut(() => newTiles.set([]));

export const boardCame = (before: BoardResponse | null, board: BoardResponse): void => newTiles.set(tilesNewOnBoard(before, board, newTiles.get()));
