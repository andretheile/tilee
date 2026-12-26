// What the gallery looks at that other areas have: the board and who looks at it, the builder that is asked for things,
// and where the person is led. The page gives it (page/gallery.tsx).

import { createContext, useContext } from 'react';
import type { BoardResponse, ThemeFile, ThemeTokens } from '../shared/index.ts';
import type { OfferedLook } from '../theme-file.ts';

export interface Surroundings {
  board: BoardResponse;
  /** The board's look, in which its tiles are drawn. */
  tokens: ThemeTokens;
  /** The board lives on the hub: the person has no AI yet, and what a script or a project needs is not there. */
  onHub: boolean;
  /** An administrator switched the person's builder off. */
  noBuilder: boolean;
  /** The person is an administrator, who decides what is proposed for everyone. */
  admin: boolean;
  /** The person's own name. */
  myName: string;
  refreshBoard: () => Promise<void>;
  /** The theme that the board has, also while the person tries a look and the page is drawn in that. */
  theme: ThemeFile;
  /** The look that they try: one of their own by its name, one of the gallery by its id. */
  triedLook: string | null;
  /** Shows the page in a look, one of their own by its name; null goes back. The page says how to keep it. */
  tryLook: (look: string | OfferedLook | null) => void;
  /** What a tile of the person's holds now. */
  contentsOf: (tile: string) => Promise<unknown>;
  /** The board goes to the tile, as soon as it shows. */
  showTile: (tile: string) => void;
  /** Leads to the tile's copies for others, where it is shared. */
  showCopies: (tile: string) => void;
  /** Leads to where the person gets an AI of their own. */
  connectAi: () => void;
  /** Leads to the questions that find somebody their first tiles; null for whoever has none to answer here. */
  askWhatFits: (() => void) | null;
  /** Puts a text into the builder's input; nothing is sent. */
  askBuilder: (text: string) => void;
  /** Sends the builder a message of the person's, as if they had typed it. */
  tellBuilder: (text: string) => Promise<void>;
  /** The same, and says which run it began, if it began one. */
  startBuilder: (text: string) => Promise<string | null>;
  /** The names of the secrets that are set; null when the server does not say. */
  secretNames: () => Promise<string[] | null>;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives the gallery its surroundings (page/gallery.tsx).');
  return around;
}
