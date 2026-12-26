// Which assistant is whose: a board has one of its own, and each of its tiles has one, those of a folder one together.

import { folderOf, type BoardResponse } from '../shared/types.ts';

/** Whether this board has an assistant whose notes its person can look into: their own board as they edit it, with a workspace. */
export const hasAssistantHere = (board: BoardResponse, onHub: boolean): boolean => board.mode === 'server' && (board.view ?? 'draft') === 'draft' && !onHub;

/** The set of notes a tile's assistant has: its own, or its folder's, as they share one chat. */
export const notesOfTile = (board: BoardResponse, tile: string): string => folderOf(board.board.pinned, tile)?.folder ?? tile;
