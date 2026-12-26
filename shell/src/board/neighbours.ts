// What the board has of areas beside it, which it does not know: the page puts it in, before anything is drawn (page/board.tsx).

import { doneElsewhere, place } from '../parts/offers.ts';
import type { BoardResponse } from '../server/index.ts';
import type { PinnedFolder } from '../shared/index.ts';

interface FolderShared {
  folder: PinnedFolder;
  /** The folder's name as it shows. */
  name: string;
  onClose: () => void;
}

/** Shares all of a folder's tiles with the same people. */
export const ShareFolder = place<FolderShared>();

/** Asks whether a tile that has just come into a folder is to be shared as the folder's other tiles are. */
export const ShareLikeFolder = place<FolderShared & { tile: string; title: string }>();

export const aboutSharing = doneElsewhere<{
  /** The folder's other tiles are all shared alike, and this one is not. */
  unlikeFolder: (folder: PinnedFolder, tile: string, board: BoardResponse) => boolean;
}>();
