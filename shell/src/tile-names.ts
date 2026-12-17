// A tile named outside its folder: "{folder} · {tile}", so that a line of Now or a notice says where
// the tile is. On the folder's own page, for a tile on the board itself, and for a tile whose folder
// has its name (a folder without a name of its own takes its cover tile's), its title alone.

import { folderName, folderOf, type BoardResponse } from '@tilee/hub/shared';
import { t } from './i18n/index.ts';

/** The tile `widget` of the board, titled `title`, as a place outside its folder names it. */
export function tileNameOutside(board: BoardResponse, widget: string, title: string): string {
  const folder = folderOf(board.board.pinned, widget);
  if (!folder) return title;
  const name = folderName(folder, (each) => board.widgets[each]?.manifest.title);
  return name === title ? title : t('{folder} · {tile}', { folder: name, tile: title });
}
