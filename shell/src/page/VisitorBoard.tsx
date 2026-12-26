// The board of a signed-in visitor on somebody else's page (visitors/PageView.tsx), which is there only to put the
// page's tiles on it. A part that loads on its own, since it brings the board's code.

import { PlaceButton, shownBoard, type PlaceButtonProps } from '../board/index.ts';
import { session } from '../entry/index.ts';
import { followSession } from './session.ts';
import './tile.ts';

/** Loads the visitor's board and follows it until the function it answers is called. */
export const startBoard = followSession;

/** "Put on my board" at a tile of the page, once the visitor's board is there. */
export function PutOnBoard(tile: Omit<PlaceButtonProps, 'board' | 'onHub'>) {
  const board = shownBoard.use();
  const { onHub } = session.use();
  return board && <PlaceButton {...tile} board={board} onHub={onHub} />;
}
