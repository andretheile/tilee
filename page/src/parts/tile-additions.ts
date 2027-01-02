// What an area adds to one of the person's own tiles: strips under its bar, a card in the place of its page, commands in its
// menu, the windows they open, and who else sees it. The tile draws them (tile/card/places.ts, `tileOffers`); who adds what,
// the page says (page/).

import type { ReactNode } from 'react';
import type { BoardResponse } from '../server/index.ts';
import type { TileMenuEntry } from './TileMenuPopover.tsx';

/** The commands about what is in a tile, in the order in which its menu has them: the tile's own, and those that areas add. */
export const TILE_COMMANDS = [
  'site', 'refresh', 'update', 'setup', 'chat', 'file', 'change', 'script', 'jobs', 'buttons', 'actions', 'connect', 'project-settings', 'home', 'knows', 'history',
] as const;

export interface TileCommand extends Omit<TileMenuEntry, 'run'> {
  key: (typeof TILE_COMMANDS)[number];
  /** `button`: the menu's button, which has the place of the command once the menu is closed. */
  run: (button: HTMLElement) => void;
}

/** For a command that opens a window: the button gets the focus first, as the window gives it back to what had it. */
export const withFocus = (open: () => void) => (button: HTMLElement) => (button.focus(), open());

/** One of the person's own tiles, for whoever adds something to it. */
export interface OwnTile {
  name: string;
  /** Its title; its name for one that is not there. */
  title: string;
  board: BoardResponse;
  /** What the board has of it; none for a tile that is not there or whose files are broken. */
  info: BoardResponse['widgets'][string] | undefined;
  /** Opens the settings at the projects, or at the card of one; none on a board without accounts. */
  onProjects?: (project?: string) => void;
}

export interface TileAddition {
  /** Under its bar, below the strip of its refresh. While one is there the tile has something to tell, and never collapses by itself. */
  strips?: ReactNode;
  /** What stands in the place of its page: a card that wants the person first; `unknown` while that is not known yet, and nothing shows. */
  instead?: { card: ReactNode } | 'unknown' | null;
  commands?: readonly TileCommand[];
  /** The windows that are open. */
  windows?: ReactNode;
  /** Opens the window with the tile's push address: the tile's history leads there. */
  onPush?: () => void;
  /** Opens the window that starts its jobs, under `button`: a button of the tile's own page may lead there. */
  onJobs?: (button: HTMLElement) => void;
  /** Opens the window in which the person allows what its buttons do outside of it: at a press on one before that. */
  onActions?: () => void;
  /** Opens the window that shares it. */
  onShare?: () => void;
  /** Somebody else sees it: who, for the tooltip of its title and its menu, and the mark in its bar. */
  seenBy?: { note: string; mark: ReactNode };
}
