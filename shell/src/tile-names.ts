// A tile named outside its folder: "{folder} · {tile}", so that a line of Now or a notice says where
// the tile is. On the folder's own page, and for a tile on the board itself, its title alone.

import { folderName, folderOf, type BoardResponse } from '@tilee/hub/shared';
import { t } from './i18n/index.ts';

/** The tile `widget` of the board, titled `title`, as a place outside its folder names it. */
export function tileNameOutside(board: BoardResponse, widget: string, title: string): string {
  const folder = folderOf(board.board.pinned, widget);
  if (!folder) return title;
  return t('{folder} · {tile}', { folder: folderName(folder, (name) => board.widgets[name]?.manifest.title), tile: title });
}
