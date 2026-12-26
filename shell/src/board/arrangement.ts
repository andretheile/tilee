// Where the tiles stand, on the board and on the person's public page: as the board has it, or as they moved them a moment
// ago.

import { withoutTile } from '../folders.ts';
import { firstFree } from '../layout.ts';
import { t } from '../i18n/index.ts';
import { edits } from '../parts/edits.ts';
import { madeOf, type Read } from '../parts/store.ts';
import { ask, askOnce, type BoardLayout } from '../server/index.ts';
import { hasPinnedWidget, type PinnedEntry, type PinnedTile } from '../shared/index.ts';
import { board, loadBoard, showBoard, whenBoardCame } from './loaded.ts';

const onBoard = edits<PinnedEntry[]>({
  name: 'layout',
  put: (pinned) => askOnce('PUT /api/layout', { body: { pinned } }),
  of: ({ board }) => board.pinned,
  notMade: (reason) => t('The new arrangement was not saved. {reason}', { reason }),
});

/** The public page's own arrangement; null has it follow the board. */
const onPage = edits<PinnedTile[] | null>({
  name: 'page',
  put: (pinned) => askOnce('PUT /api/layout', { body: { page: pinned && { pinned } } }),
  of: ({ board }) => board.page?.pinned ?? null,
  notMade: (reason) => t("The page's arrangement was not saved. {reason}", { reason }),
});

/** Saves where everything on the board stands. */
export const saveLayout = onBoard.send;

/** Saves where the tiles of the public page stand; null goes back to the board's order. */
export const savePageLayout = onPage.send;

/** A change of either that is on its way, in a component. */
export const useLayoutOnItsWay = onBoard.use;
export const usePageLayoutOnItsWay = onPage.use;

/** Everything that stands on the board, as the person has it before them. */
const pinnedNow = (): readonly PinnedEntry[] => onBoard.get()?.value ?? board.get()?.board.pinned ?? [];

/** Puts a tile, such as one that somebody shares (`@owner/name`), in the first free place, at its own size. */
export async function putOnBoard(tile: string, size: { w: number; h: number }): Promise<void> {
  const pinned = pinnedNow();
  if (!hasPinnedWidget(pinned, tile)) await saveLayout([...pinned, { widget: tile, ...firstFree(pinned, size) }]);
}

/** Takes a tile off the board, or out of its folder; the tile itself stays where it is. A folder left without a tile goes. */
export async function takeOffBoard(tile: string): Promise<void> {
  await saveLayout(withoutTile(pinnedNow(), tile));
}

/** Removes a tile from a board that lives on the hub, out of its folder too. Its data stays 7 days, and the board's history can bring it back. */
export async function removeTile(tile: string): Promise<void> {
  await ask('DELETE /api/widgets/{tile}', { tile });
  await loadBoard();
}

/** The board stands in the person's own order again, for the rest of a day that a routine arranged it for. */
export async function backToOwnOrder(): Promise<void> {
  showBoard(({ arranged: _, ...own }) => own);
  try {
    await ask('DELETE /api/arranged');
  } finally {
    void loadBoard();
  }
}

// An arrangement that the board has is no longer on its way.
whenBoardCame(({ board }) => {
  onBoard.seen(board);
  onPage.seen(board);
});

/** What the board holds, with the arrangement that is on its way. */
export const shownLayout: Read<BoardLayout | null> = madeOf([board, onBoard, onPage], (now, pinned, page) => {
  if (!now || (!pinned && !page)) return now?.board ?? null;
  const { page: before, ...rest } = now.board;
  const shown = page ? page.value && { pinned: page.value } : before;
  return { ...rest, pinned: pinned?.value ?? rest.pinned, ...(shown && { page: shown }) };
});
