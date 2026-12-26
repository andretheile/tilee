// What every area may have the board do, which it does without knowing them (page/board.tsx).

import type { PinnedTile } from '../shared/index.ts';
import { doneElsewhere } from './offers.ts';

export const toBoard = doneElsewhere<{
  /** Brings a tile into view, on the board or in its folder, as soon as it is there. */
  showTile: (tile: string) => void;
  /** Puts a tile that is not on the board there, at its foot. */
  putOnBoard: (tile: string, size: Pick<PinnedTile, 'w' | 'h'>) => Promise<void>;
}>();
