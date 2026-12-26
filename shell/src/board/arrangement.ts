// Where the tiles stand, on the board and on the person's public page: as the board has it, or as they moved them a moment
// ago.

import { useMemo } from 'react';
import { withoutTile } from '../folders.ts';
import { firstFree } from '../layout.ts';
import { t } from '../i18n/index.ts';
import { edits } from '../parts/edits.ts';
import { askOnce } from '../server/index.ts';
import { hasPinnedWidget, type BoardResponse, type PinnedEntry, type PinnedTile } from '../shared/index.ts';

type Layout = BoardResponse['board'];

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
const pinnedNow = (board: BoardResponse | null): readonly PinnedEntry[] => onBoard.get()?.value ?? board?.board.pinned ?? [];

/** Puts a tile, such as one that somebody shares (`@owner/name`), in the first free place, at its own size. */
export async function putOnBoard(board: BoardResponse | null, tile: string, size: { w: number; h: number }): Promise<void> {
  const pinned = pinnedNow(board);
  if (!hasPinnedWidget(pinned, tile)) await saveLayout([...pinned, { widget: tile, ...firstFree(pinned, size) }]);
}

/** Takes a tile off the board, or out of its folder; the tile itself stays where it is. A folder left without a tile goes. */
export async function takeOffBoard(board: BoardResponse | null, tile: string): Promise<void> {
  await saveLayout(withoutTile(pinnedNow(board), tile));
}

/** The hub's next board is here: an arrangement that it has is no longer on its way. */
export function arrangementSeen(board: BoardResponse): void {
  onBoard.seen(board);
  onPage.seen(board);
}

/** What the board holds, with the arrangement that is on its way. */
export function useShownLayout(layout: Layout | null): Layout | null {
  const pinned = onBoard.use();
  const page = onPage.use();
  return useMemo(() => {
    if (!layout || (!pinned && !page)) return layout;
    const { page: before, ...rest } = layout;
    const shown = page ? page.value && { pinned: page.value } : before;
    return { ...rest, pinned: pinned?.value ?? layout.pinned, ...(shown && { page: shown }) };
  }, [layout, pinned, page]);
}
