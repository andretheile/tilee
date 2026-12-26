// What the gallery looks at that other areas have: the board as it shows, and the way to a tile's copies. The page gives it
// (page/gallery.tsx).

import { createContext, useContext } from 'react';
import type { BoardResponse } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';

export interface Surroundings {
  board: BoardResponse;
  /** The board's look, in which its tiles are drawn. */
  tokens: ThemeTokens;
  /** Leads to the tile's copies for others, where it is shared. */
  showCopies: (tile: string) => void;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives the gallery its surroundings (page/gallery.tsx).');
  return around;
}
