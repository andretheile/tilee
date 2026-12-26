// What the tiles take from the page they are on: the board, and what else it knows of them and can do for them. The page
// says it once (page/tile.ts). A visitor's page says nothing and shows tiles all the same, without what is in here.

import { useSyncExternalStore } from 'react';
import type { Told } from '../i18n/said.ts';
import { kept, useKept, type ProposedContents } from '../server/index.ts';
import { parseWidgetRef, type AccountUser, type BoardResponse, type BoardView } from '../shared/index.ts';
import { shownTitle } from './names.ts';

export interface Around {
  /** `hearer` runs whenever something of what stands here is another one. */
  readonly subscribe: (hearer: () => void) => () => void;
  readonly board: () => BoardResponse | null;
  /** Which of the person's boards the page shows: their draft, or what is published. */
  readonly view: () => BoardView;
  /** The person who is signed in, by their handle. */
  readonly me: () => string | null;
  /** The person who acts for the account, where several do; null where the account is theirs alone. */
  readonly actor: () => AccountUser | null;
  /** The board lives on the hub, without a workspace and so without an assistant. */
  readonly onHub: () => boolean;
  /** There is a builder to ask, who changes tiles: not without a workspace, nor where an administrator switched it off. */
  readonly hasBuilder: () => boolean;

  /** Shows the board so from here on, until the hub's next answer. */
  readonly show: (board: BoardResponse) => void;
  /** Asks the hub for the board. */
  readonly refresh: () => Promise<void>;
  /** Takes a tile off the board, on its own or out of its folder; what is in it stays. */
  readonly takeOff: (tile: string) => Promise<void>;
  /** Says something on the board, outside every tile. */
  readonly say: (message: Told, tone?: 'info') => void;
  /** The hub knows this browser no more. */
  readonly signedOut: () => void;
  /** Opens a tile's chat with files for the assistant, for the person to send. */
  readonly giveFiles: (tile: string, chat: { key: string; title: string }, files: readonly File[]) => Promise<void>;
  /** Has the assistant, or the routine, read once more what it proposed for a tile that changed since. */
  readonly readAgain: (made: ProposedContents) => Promise<void>;
}

let page: Around | null = null;

/** The page says what the tiles stand on, before the first of them is drawn. */
export function standOn(around: Around): void {
  page = around;
}

export function around(): Around {
  if (!page) throw new Error('The page says what its tiles stand on (page/tile.ts).'); // i18n-ignore: for whoever builds the page
  return page;
}

/** Something of the board or of the page around it, in a component: drawn again when it is another one. */
export const useAround = <T>(select: (page: Around) => T): T => useSyncExternalStore(around().subscribe, () => select(around()));

/** A tile's title as the page knows it, for one of the person's or one that is shared with them; null where it knows none. */
export function knownTitle(tile: string): string | null {
  const shared = kept('GET /api/shared').get().value?.widgets.find((one) => one.ref === tile);
  return shownTitle(around().board()?.widgets[tile]?.manifest) ?? shownTitle(shared?.manifest) ?? null;
}

/** The same, and its name for one without. */
export const titleOf = (tile: string): string => knownTitle(tile) ?? parseWidgetRef(tile)?.name ?? tile;

/** The same in a component, in the language that the page has now. */
export function useTitleOf(): (tile: string) => string {
  useAround((page) => page.board());
  useKept(kept('GET /api/shared'));
  return titleOf;
}
