// What signing in and the account need of the rest of the page, which the page gives them (page/entry.tsx).

import { createContext, useContext } from 'react';
import type { ThemeFile } from '../shared/index.ts';

export interface Surroundings {
  /** The server's name (APP_NAME). */
  appName: string;
  /** The board belongs to an account of a server. */
  accounts: boolean;
  /** The board's own theme, also while another look is tried on it. */
  ownTheme: ThemeFile | null;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives signing in its surroundings (page/entry.tsx).');
  return around;
}
