// Which tiles are new on the board: the ones that came onto it while the page was open, by whatever way
// (the gallery, the builder, Shared with me, another device). The board marks them until the person has
// seen them, and goes to the one the person has just added (show-new-tiles.ts).

import { allPinnedWidgets, hasPinnedWidget, type BoardResponse } from './shared/index.ts';

/**
 * The widgets that are new on `board`: the `known` ones still on it, and those `before` did not have. A
 * tile that moved into a folder or out of one is not new. Another account's board, or the published one
 * beside the draft, is no board to compare with: nothing is new on it.
 */
export function tilesNewOnBoard(before: BoardResponse | null, board: BoardResponse, known: readonly string[]): readonly string[] {
  if (board.mode !== 'server' || !before || before.user !== board.user || (before.view ?? 'draft') !== 'draft' || (board.view ?? 'draft') !== 'draft') return [];
  const came = allPinnedWidgets(board.board.pinned).filter((widget) => !known.includes(widget) && !hasPinnedWidget(before.board.pinned, widget));
  const still = known.filter((widget) => hasPinnedWidget(board.board.pinned, widget));
  return came.length === 0 && still.length === known.length ? known : [...still, ...came];
}
