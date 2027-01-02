// What the page does for the person's AIs: it has them from the start, for whoever asks what they can do now.

import { agents } from '../agents/index.ts';
import { useWithEachBoard } from '../board/index.ts';
import type { BoardResponse } from '../server/index.ts';

const needAgents = () => void agents.need();

/** The page has the AIs from its first board on. Where the hub did not give them, the next board tries again. */
export function useAgentsLoaded(board: BoardResponse): void {
  useWithEachBoard(needAgents, board.mode === 'server');
}
