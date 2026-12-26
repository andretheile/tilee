import { useCallback } from 'react';
import { kept, useKept } from '../server/index.ts';
import type { BoardResponse } from '../shared/index.ts';
import { nameWithout, shownTitle } from '../tile/index.ts';

const shared = kept('GET /api/shared');

/** What the board calls a tile, by its name: its title, of somebody else's too, or what can be said of one that is gone. */
export function useTitleOf(board: BoardResponse): (tile: string) => string {
  const ofOthers = useKept(shared).value;
  return useCallback(
    (tile) => shownTitle(board.widgets[tile]?.manifest) ?? shownTitle(ofOthers?.widgets.find(({ ref }) => ref === tile)?.manifest) ?? nameWithout(board, tile),
    [board, ofOthers],
  );
}
