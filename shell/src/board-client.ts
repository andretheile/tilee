// The one client of this page: the board (BoardApp.tsx), the wall (components/Wall.tsx) and a signed-in
// visitor of somebody's page (components/VisitorBoard.tsx) look at the same board through it. Each of them may have
// somebody signed in, so what follows from that begins here.

import { useMemo, useSyncExternalStore } from 'react';
import { boardWithEdits, BoardClient, type ClientState } from './client.ts';
import { followAccount, followFirstVisit } from './entry/index.ts';

export const client = new BoardClient();
followAccount();
followFirstVisit();

/** What it knows, as the page shows it: with the person's edits that are still on their way, and the look they try. */
export function useShownState(): ClientState {
  const raw = useSyncExternalStore(client.subscribe, client.getState);
  return useMemo(() => {
    const board = boardWithEdits(raw);
    return board === raw.board ? raw : { ...raw, board };
  }, [raw]);
}
