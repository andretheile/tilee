// The board of a signed-in visitor on somebody else's page (visitors/PageView.tsx), which is there only to put the
// page's tiles on it. A part that loads on its own, since it brings the board's client.

import { client, useShownState } from '../board-client.ts';
import { PlaceButton, type PlaceButtonProps } from '../board/index.ts';
import '../page/tile.ts';

/** Loads the visitor's board and follows it until the function it answers is called. */
export function startBoard(): () => void {
  client.start();
  return () => client.stop();
}

/** "Put on my board" at a tile of the page, once the visitor's board is there. */
export function PutOnBoard(tile: Omit<PlaceButtonProps, 'board' | 'onHub'>) {
  const { board, workspaceMode } = useShownState();
  return board && <PlaceButton {...tile} board={board} onHub={workspaceMode === 'hub'} />;
}
