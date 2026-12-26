// Which assistant is whose: a board has one of its own, and each of its tiles has one, those of a folder one together.

import { folderOf, type PinnedEntry } from '../shared/types.ts';

interface Board {
  mode: string;
  view?: string;
  board: { pinned: readonly PinnedEntry[] };
}

/** Whether this board has an assistant whose notes its person can look into: their own board as they edit it, with a workspace. */
export const hasAssistantHere = (board: Board, onHub: boolean): boolean => board.mode === 'server' && (board.view ?? 'draft') === 'draft' && !onHub;

/** The set of notes a tile's assistant has: its own, or its folder's, as they share one chat. */
export const notesOfTile = (board: Board, tile: string): string => folderOf(board.board.pinned, tile)?.folder ?? tile;
