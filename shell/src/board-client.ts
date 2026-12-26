// The one client of this page: the board (BoardApp.tsx), the wall (page/Wall.tsx) and a signed-in
// visitor of somebody's page (page/VisitorBoard.tsx) look at the same board through it. Each of them may have
// somebody signed in, so what follows from that begins here.

import { useMemo, useSyncExternalStore } from 'react';
import { shownBoard } from './board/index.ts';
import { BoardClient, type ClientState } from './client.ts';
import { followAccount, followFirstVisit } from './entry/index.ts';

export const client = new BoardClient();
followAccount();
followFirstVisit();

/** What it knows, as the page shows it: with the person's edits that are still on their way, and the look they try. */
export function useShownState(): ClientState {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const board = shownBoard.use() as ClientState['board'];
  return useMemo(() => (board === state.board ? state : { ...state, board }), [state, board]);
}
