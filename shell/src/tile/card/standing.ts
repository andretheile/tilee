// How a tile stands on the page that shows it, whatever is in it: at rest among others, as the cover of a folder, as one
// line of a list, or opened in its sheet.

import type { ReactNode } from 'react';
import type { TileMenuEntry } from '../../parts/TileMenuPopover.tsx';
import { openTile } from '../../parts/sheet.ts';

/** On the board or in a folder (`pinned`), on Shared with me (`shared`), each as its cover, whose title opens it; or opened, in its sheet (`full`). */
export type Zone = 'pinned' | 'full' | 'shared';

/** Whether it is collapsed to its bar (the person's choice, else what its page says), and the person's control for that. */
export interface TileCollapse {
  collapsed: boolean;
  /** The workspace is offline: the choice is kept with the board. */
  disabled: boolean;
  onToggle: () => void;
}

/** An opened tile's size: as large as the window or not, and the change of it. */
export interface SheetFull {
  on: boolean;
  toggle: () => void;
}

/** A folder whose cover is this tile. */
export interface FolderCoverOf {
  name: string;
  open: () => void;
  /** The line that names its tiles. */
  foot: ReactNode;
  /** Which of its tiles others changed, in place of the cover tile's own line. */
  news: ReactNode;
  /** The folder's own menu, in place of the cover tile's, which the tile has in its folder. */
  menu: ReactNode;
  /** Another of its tiles has something wrong. */
  wrong?: boolean;
}

export interface Standing {
  zone: Zone;
  /** At rest: opens it, over the page or its folder. A folder's cover opens the folder. */
  onOpen?: () => void;
  /** At rest: opens it as large as the window. */
  onFull?: () => void;
  /** In its sheet: closes it. */
  onClose?: () => void;
  /** In its sheet: the id of its title, which names the sheet. */
  titleId?: string;
  /** In its sheet: its size. */
  full?: SheetFull;
  folderCover?: FolderCoverOf;
  /** The entry whose colour it has, in a look that gives each one: a folder that it is the cover of. Left out: its own. */
  paintAs?: string;
  /**
   * The board's commands in its menu: where it stands (into a folder, out of one, its folder's cover, off the board), and
   * arranging the page it is on, wherever the board can be arranged.
   */
  places?: readonly TileMenuEntry[];
  /** On the board or a folder's page, outside arranging. */
  collapse?: TileCollapse;
  /** One line of the list (looks.ts, `list`): the words the page has for it where the tile has no form of one line. */
  line?: string;
}

/** How it stands on the board: at rest its title opens it, over the board or the page of its folder (`folder`). */
export function onBoard(name: string, folder: string | null, at: Omit<Standing, 'onOpen' | 'onFull'>): Standing {
  const { zone, folderCover } = at;
  return {
    ...at,
    onOpen: folderCover?.open ?? (zone === 'full' ? undefined : () => openTile(name, 'board', folder)),
    onFull: folderCover || zone === 'full' ? undefined : () => openTile(name, 'board', folder, true),
  };
}

/** The same for one that shows nothing: there is nothing to see in full screen. */
export const withoutSizes = ({ onFull: _onFull, full: _full, ...at }: Standing): Standing => at;
