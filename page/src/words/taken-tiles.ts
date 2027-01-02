// What more than one part of the page says of a tile that comes from somebody else, or is started from.

import { formatNumber, t } from '../i18n/index.ts';

/** The menu's and the card's word for an update to version `to` (null: a starter, which has no number). */
export function updateLabel(to: number | null): string {
  return to === null ? t('Update…') : t('Update to version {n}…', { n: formatNumber(to) });
}

/** What begins a request to change a tile, in the builder's input: the tile by its name. */
export function changeRequest(tile: string): string {
  return t('Change {name}: ', { name: tile });
}

/**
 * Whose tile it is, said wherever another person's widget comes onto the person's board: a take of their
 * entry, an update of it, and putting their shared widget on one's board. "Comes from", not "made by":
 * they may have taken it from somebody else. "May see": a tile's page can pass on what is typed into it,
 * and what an editor writes into a shared tile is its owner's data.
 */
export function othersPageSentence(name: string): string {
  return t('This tile comes from {name}, who may be able to see what you type into it. Only add it if you trust them.', { name });
}
