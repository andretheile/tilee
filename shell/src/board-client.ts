// The one client of this page: the board (BoardApp.tsx), the wall (components/Wall.tsx) and a signed-in
// visitor of somebody's page (page/VisitorBoard.tsx) look at the same board through it.

import { useMemo, useSyncExternalStore } from 'react';
import { shownBoard } from './board/index.ts';
import { BoardClient, type ClientState } from './client.ts';

export const client = new BoardClient();

/** What it knows, as the page shows it: with the person's edits that are still on their way, and the look they try. */
export function useShownState(): ClientState {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const board = shownBoard.use() as ClientState['board'];
  return useMemo(() => (board === state.board ? state : { ...state, board }), [state, board]);
}
