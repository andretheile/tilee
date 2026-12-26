// What sharing looks at that other areas have: who the person is, their board and what is in its tiles, and what other
// areas put into its windows. The page gives it (page/sharing.tsx).

import { createContext, useContext, type ComponentType } from 'react';
import type { PeopleAnswer } from '../server/index.ts';
import type { BoardResponse } from '../shared/index.ts';

export interface Surroundings {
  /** The person's handle here. */
  handle: string;
  /** The name they chose; null until it is known. */
  name: string | null;
  /** This server's name, as it stands in a person's full address; null where it has none. */
  server: string | null;
  board: BoardResponse;
  /** They act for a page account, whose tiles these are. */
  acting: boolean;
  /** They have a builder, whose work it is to make copies of a tile. */
  hasBuilder: boolean;
  /** What is in a tile of their board, or in one of somebody else's that they see. */
  contentsOf: (tile: string) => Promise<unknown>;
  /** The tiles of theirs that the builder finished, which are those that can be shared. */
  finishedTiles: () => Promise<ReadonlySet<string>>;
  /** Tells a tile whether it may show their name; everything that shows this tile follows. */
  answerTile: (tile: string, answer: PeopleAnswer) => Promise<void>;
  /** Puts tiles of others into a new folder on their board. */
  makeFolder: (name: string, tiles: readonly { ref: string; size: { w: number; h: number } }[]) => Promise<void>;
  /** Copies of a tile for others, at the end of its Share dialog. */
  Copies: ComponentType<{ name: string; title: string }>;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives sharing its surroundings (page/sharing.tsx).');
  return around;
}
