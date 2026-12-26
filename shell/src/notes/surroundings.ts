// What the notes look at that other areas have: the board with its tiles, the chats of their assistants, and what a tile
// holds. The page gives it (page/notes.tsx) as long as those areas' answers have no types from the hub.

import { createContext, useContext, useEffect } from 'react';
import type { DataEntry } from '../data-source.ts';
import { isWaking } from '../rules/workspace.ts';
import type { Conversation, TileChat } from '../server/index.ts';
import type { BoardResponse } from '../shared/index.ts';
import type { SetKey } from './pages.ts';

export interface Surroundings {
  board: BoardResponse | null;
  /** The board lives on the hub: the person has no AI yet. */
  onHub: boolean;
  /** The person acts for one of their page accounts, which neither shows notes to others nor is shown any. */
  acting: boolean;
  /** The chats that tiles and folders have; null until they were loaded. */
  tileChats: readonly TileChat[] | null;
  loadTileChats: () => Promise<void>;
  /** The title of a tile that somebody shares with the person, by `@owner/name`. */
  titleOfShared: (ref: string) => string | undefined;
  /** Sends the text to the assistant that has these notes, as the person's, and shows its chat. `title`: what a new chat is called. */
  askAssistant: (set: SetKey, title: string, text: string) => Promise<void>;
  showAnswer: (conversation: string, message: string) => void;
  newConversation: (conversation: Conversation) => Promise<void>;
  /** What a tile holds: `hear` gets it whenever it is another one, `load` asks for it. */
  tileData: { hear: (tile: string, hearer: (entry: DataEntry) => void) => () => void; load: (tile: string) => Promise<DataEntry> };
  /** Puts a tile that was taken off back on the board. */
  putOnBoard: (tile: string) => Promise<void>;
  /** Brings a tile of the board into view. */
  showTile: (tile: string) => void;
  /** The person answered somebody who wants to show them notes: the bell says so too. */
  answered: () => void;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives the notes their surroundings (page/notes.tsx).');
  return around;
}

/** Whether the workspace is waking now, so that a request sent for it waits. */
export const useWaking = (): boolean => isWaking(useSurroundings().board?.workspace);

/** Has the chats of the tiles' assistants loaded, for their names and for which conversation is whose. */
export function useTileChats(wanted = true): void {
  const { tileChats, loadTileChats } = useSurroundings();
  const known = tileChats !== null;
  useEffect(() => {
    if (!known && wanted) void loadTileChats().catch(() => {});
  }, [known, wanted, loadTileChats]);
}
