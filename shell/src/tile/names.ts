// A tile's name for the person: its title in the page's language (manifestTitle). And a tile named
// outside its folder: "{folder} · {tile}", so that a line of Now or a notice says where the tile is.
// On the folder's own page, for a tile on the board itself, and for a tile whose folder has its name
// (a folder without a name of its own takes its cover tile's), its title alone. A board's own title, and
// several names in one sentence, are here too.

import type { BoardResponse, EndedShare, SharedTitle, WidgetManifest } from '../server/index.ts';
import { folderName, folderOf, manifestConnect, manifestStep, manifestTitle, parseWidgetRef, type WidgetSetupStep } from '../shared/index.ts';
import { language, t } from '../i18n/index.ts';

/** The title of a board that names none; the page shows it in the reader's language. */
const DEFAULT_BOARD_TITLE = 'My board'; // i18n-ignore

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
  return name === title ? title : t('{tile} ({folder})', { folder: name, tile: title });
}

/** Whose assistant a tile of the board has, by name: its own, or its folder's. */
export function assistantName(board: BoardResponse, tile: string, title: string): string {
  const folder = folderOf(board.board.pinned, tile);
  return folder ? folderName(folder, (each) => shownTitle(board.widgets[each]?.manifest)) : title;
}

/** The title of somebody else's tile that came without its manifest, in the page's language. */
export function sharedTitle(title: SharedTitle): string {
  return title[language()]?.title ?? title.title;
}

/** The title a tile had when it was last shared with the person, in the page's language. */
export function endedTitle(ended: EndedShare): string {
  return sharedTitle(ended.title);
}

/** "Mira Example stopped sharing “To-do”": what is said of a tile whose share ended, or of one that its server has not sent. */
export function endedSentence(ended: EndedShare): string {
  const values = { name: ended.owner.name, title: endedTitle(ended) };
  return ended.waits ? t('“{title}” from {name} is not here at the moment', values) : t('{name} stopped sharing “{title}”', values);
}

/** What follows from it for the person who had it on their board. */
export function endedText(ended: EndedShare): string {
  return ended.waits ? t('It is on another server, which has not sent it. It comes back by itself.') : t('It shows nothing any more. If they share it again, it comes back.');
}

/**
 * What to call a tile on the board that has no manifest: the title it had when it was last shared, or,
 * for another account's tile the board knows nothing of, words instead of its reference.
 */
export function nameWithout(board: BoardResponse, name: string): string {
  if (!parseWidgetRef(name)) return name;
  const ended = board.ended?.[name];
  return ended ? endedTitle(ended) : t('A tile that is not shared with you');
}

/** A board's title as the page shows it: a board that names none is "My board" in the page's language. */
export function boardTitle(title: string): string {
  return title === DEFAULT_BOARD_TITLE ? t('My board') : title;
}

/** "A", "A and B", "A, B and C": names joined as a sentence says them. */
export function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return t('{items} and {last}', { items: items.slice(0, -1).join(', '), last: items.at(-1) ?? '' });
}
