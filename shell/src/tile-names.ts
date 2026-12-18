// A tile's name for the person: its title in the page's language (manifestTitle). And a tile named
// outside its folder: "{folder} · {tile}", so that a line of Now or a notice says where the tile is.
// On the folder's own page, for a tile on the board itself, and for a tile whose folder has its name
// (a folder without a name of its own takes its cover tile's), its title alone.

import { folderName, folderOf, manifestConnect, manifestStep, manifestTitle, type BoardResponse, type WidgetManifest, type WidgetSetupStep } from '@tilee/hub/shared';
import { language, t } from './i18n/index.ts';

/** A tile's title in the page's language: from its widget.json's `en`/`de` where it gives one. */
export function shownTitle(manifest: WidgetManifest): string;
export function shownTitle(manifest: WidgetManifest | undefined): string | undefined;
export function shownTitle(manifest: WidgetManifest | undefined): string | undefined {
  return manifest && manifestTitle(manifest, language());
}

/** Its connect button's title in the page's language, as shownTitle; undefined for a tile without a connect script. */
export function shownConnect(manifest: WidgetManifest | undefined): string | undefined {
  return manifest && manifestConnect(manifest, language());
}

/** A set-up step's title in the page's language, as shownTitle. */
export function shownStep(manifest: WidgetManifest, step: WidgetSetupStep): string {
  return manifestStep(manifest, step, language());
}

/** The tile `widget` of the board, titled `title`, as a place outside its folder names it. */
export function tileNameOutside(board: BoardResponse, widget: string, title: string): string {
  const folder = folderOf(board.board.pinned, widget);
  if (!folder) return title;
  const name = folderName(folder, (each) => shownTitle(board.widgets[each]?.manifest));
  return name === title ? title : t('{folder} · {tile}', { folder: name, tile: title });
}
