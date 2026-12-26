// What sharing looks at that other areas have: the person's board, and what other areas put into its windows. The page gives it (page/sharing.tsx).

import { createContext, useContext, type ComponentType } from 'react';
import type { BoardResponse } from '../server/index.ts';

export interface Surroundings {
  /** The person's handle here. */
  handle: string;
  board: BoardResponse;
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
