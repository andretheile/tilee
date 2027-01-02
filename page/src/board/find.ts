// Every tile of the board by its name, those in folders and the folders too, and which of them a search finds.

import { fold, searchWords } from '../rules/fold.ts';
import { folderName, isFolder, type PinnedEntry } from '../shared/index.ts';

export interface Listed {
  /** A tile's name, or the folder's key. */
  name: string;
  title: string;
  isFolder: boolean;
  /** The folder a tile is in: its key and its name. */
  folder: { key: string; name: string } | null;
  /** Whose tile it is, if not the person's own. */
  owner: string | null;
}

/** All of them by their titles, as the page's language sorts them. `ownerOf`: the name of who shares a tile. */
export function listedTiles(pinned: readonly PinnedEntry[], titleOf: (tile: string) => string, ownerOf: (tile: string) => string | null, locale: string): Listed[] {
  const tile = (name: string, folder: Listed['folder']): Listed => ({ name, title: titleOf(name), isFolder: false, folder, owner: ownerOf(name) });
  const all = pinned.flatMap((entry) => {
    if (!isFolder(entry)) return [tile(entry.widget, null)];
    const folder = { key: entry.folder, name: folderName(entry, titleOf) };
    return [{ name: folder.key, title: folder.name, isFolder: true, folder: null, owner: null }, ...entry.subTiles.map(({ widget }) => tile(widget, folder))];
  });
  const byTitle = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  return all.sort((a, b) => byTitle.compare(a.title, b.title) || Number(b.isFolder) - Number(a.isFolder));
}

/**
 * Those that have every typed word in their title, their folder's name or their owner's: first the ones
 * whose title begins with what was typed, then those with a word in it that does, then the others.
 */
export function foundTiles(listed: readonly Listed[], query: string): Listed[] {
  const words = searchWords(query);
  const typed = words.join(' ');
  const rank = (title: string) => (title.startsWith(typed) ? 0 : ` ${title}`.includes(` ${typed}`) ? 1 : title.includes(typed) ? 2 : 3);
  return listed
    .filter(({ title, folder, owner }) => {
      const text = fold(`${title} ${folder?.name ?? ''} ${owner ?? ''}`);
      return words.every((word) => text.includes(word));
    })
    .map((one, at) => ({ one, at, rank: rank(fold(one.title)) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ one }) => one);
}
