// What the workbench looks at that other areas have: the workspace and who works in it, the person's tiles, and the step
// that asks for a password again. The page gives it (page/workbench.tsx) as long as those areas' answers have no types
// from the hub.

import { createContext, useContext } from 'react';
import type { PasswordAgain } from '../components/SignIns.tsx';
import type { DataEntry } from '../data-source.ts';
import { isWaking } from '../rules/workspace.ts';
import type { AgentName, BoardResponse, ConfirmReturn, WorkspaceStatus } from '../shared/index.ts';
import { shownTitle } from '../tile-names.ts';

export interface Surroundings {
  /** The account's handle, for what this browser keeps. */
  handle: string;
  /** The board lives on the hub: the person has no AI yet. */
  onHub: boolean;
  /** The person acts for one of their page accounts, which have no connector and no yes to one. */
  acting: boolean;
  /** An administrator switched the person's builder off. */
  noBuilder: boolean;
  /** The settings offer a workspace of one's own. */
  offersOwn: boolean;
  workspace: WorkspaceStatus | null;
  /** The AIs that are signed in there. */
  signedIn: readonly AgentName[];
  /** The tiles of the board by their names, the person's own and others'. */
  widgets: BoardResponse['widgets'];
  /**
   * Waits for the workspace where it sleeps or could not be woken: what is sealed on this page is sealed for the runner
   * that is there. Says whether it had to.
   */
  untilThere: () => Promise<boolean>;
  /** Tells whenever the workspace is there again, or away. */
  whenThere: (tile: string, hearer: (there: boolean) => void) => (() => void) | null;
  /** Has the server run the workspace. */
  runOnServer: () => Promise<void>;
  /** Has the board loaded, as what was done changed it. */
  refreshBoard: () => Promise<void>;
  /** Brings a tile of the board into view. */
  showTile: (tile: string) => void;
  /** What a tile holds: `hear` gets it whenever it is another one, `load` asks for it. */
  tileData: { hear: (tile: string, hearer: (entry: DataEntry) => void) => () => void; load: (tile: string) => Promise<DataEntry> };
  /** The step that asks for the password again (components/SignIns.tsx). */
  usePasswordAgain: (back: ConfirmReturn, remember: () => object) => PasswordAgain;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives the workbench its surroundings (page/workbench.tsx).');
  return around;
}

/** Whether the workspace is waking now, so that a request sent for it waits. */
export const useWaking = (): boolean => isWaking(useSurroundings().workspace);

/** What a tile is called; its name for one that is not there. */
export function useTitleOf(): (tile: string) => string {
  const { widgets } = useSurroundings();
  return (tile) => shownTitle(widgets[tile]?.manifest) ?? tile;
}
