// What signing in and the account need of the rest of the page, which the page gives them (page/entry.tsx).

import { createContext, useContext } from 'react';
import type { ThemeFile, WorkspaceStatus } from '../shared/index.ts';

export interface Surroundings {
  /** The server's name (APP_NAME). */
  appName: string;
  /** The board belongs to an account of a server. */
  accounts: boolean;
  /** Where the person's AI runs, as the hub says it is now; null on a board without one. */
  workspace: WorkspaceStatus | null;
  /** The board's own theme, also while another look is tried on it. */
  ownTheme: ThemeFile | null;
  /** The zip file of the person's tiles, handed to the browser; `left`: how many files are missing in it. */
  downloadTiles: (from?: 'hub') => Promise<{ left: number }>;
  /** Whether the person has written to whoever answers them, the builder or else the assistant; undefined while not known. */
  hasWritten: boolean | undefined;
  /** Loads what says so. */
  loadWritten: () => void;
  /** Opens the chat where the first request is written. */
  beginRequest: () => void;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives signing in its surroundings (page/entry.tsx).');
  return around;
}
