// What the day looks at that other areas have: whose board it is, which tiles are on it, and who sees them. The page gives
// it (page/day.tsx).

import { createContext, useContext } from 'react';

export interface Surroundings {
  /** What the server is called here. */
  appName: string;
  /** The person's account; null on a hub without accounts, which has no notices and no channels. */
  account: string | null;
  /** The person's own tiles, by their titles. Worked out only for whoever asks: the page gives this with every board. */
  tiles: () => readonly { name: string; title: string }[];
  /** Who sees a tile of theirs, in a sentence. A hook, for what shows it: with whom it is shared may change. */
  useAudienceOf: () => (tile: string) => string;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives the day its surroundings (page/day.tsx).');
  return around;
}
