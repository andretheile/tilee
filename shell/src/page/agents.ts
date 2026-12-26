// What the page does for the person's AIs: it has them from the start, for whoever asks what they can do now.

import { useEffect } from 'react';
import { agents } from '../agents/index.ts';
import type { BoardResponse } from '../server/index.ts';

/** The page has the AIs from its first board on. Where the hub did not give them, the next board tries again. */
export function useAgentsLoaded(board: BoardResponse): void {
  useEffect(() => {
    if (board.mode === 'server' && !agents.get().value) void agents.load();
  }, [board]);
}
