// The one client of this page: the board (BoardApp.tsx), the wall (components/Wall.tsx) and a signed-in
// visitor of somebody's page (components/VisitorBoard.tsx) look at the same board through it.

import { useMemo, useSyncExternalStore } from 'react';
import { boardWithEdits, BoardClient, type ClientState } from './client.ts';

export const client = new BoardClient();

/** What it knows, as the page shows it: with the person's edits that are still on their way, and the look they try. */
export function useShownState(): ClientState {
  const raw = useSyncExternalStore(client.subscribe, client.getState);
  return useMemo(() => {
    const board = boardWithEdits(raw);
    return board === raw.board ? raw : { ...raw, board };
  }, [raw]);
}
