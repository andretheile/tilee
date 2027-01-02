// What the notes look at that other areas have: the board with its tiles, and the chats of their assistants. The page gives
// it (page/notes.tsx).

import { createContext, useContext, useEffect } from 'react';
import type { Conversation, TileChat, BoardResponse } from '../server/index.ts';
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
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives the notes their surroundings (page/notes.tsx).');
  return around;
}

/** Has the chats of the tiles' assistants loaded, for their names and for which conversation is whose. */
export function useTileChats(wanted = true): void {
  const { tileChats, loadTileChats } = useSurroundings();
  const known = tileChats !== null;
  useEffect(() => {
    if (!known && wanted) void loadTileChats().catch(() => {});
  }, [known, wanted, loadTileChats]);
}
