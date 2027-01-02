// Whether a tile that was just put into a folder is shared as the folder's other tiles are. The window that asks about it
// is ShareLikeFolder.tsx.

import type { Audience, BoardResponse } from '../server/index.ts';
import { parseWidgetRef, tileReach, type PinnedFolder } from '../shared/index.ts';
import { shares } from './shares.ts';

/** Whom a tile is shared with by name, by list and as users of the server: what a folder's tiles can have alike. */
type SharedAlike = Pick<Audience, 'lists' | 'persons' | 'instance'>;

export const NOBODY: SharedAlike = { lists: [], instance: false };

/** One tile's sharing as a key: its people and lists with what each may do, and everyone on the server. */
function shareKey(audience: SharedAlike): string {
  const persons = (audience.persons ?? []).map((one) => `${one.handle}:${one.access}`).sort();
  const lists = audience.lists.map((one) => `${one.id}:${one.access}`).sort();
  return JSON.stringify([persons, lists, audience.instance]);
}

/**
 * Whom a tile just put into the folder would be shared with to be like the rest: the people every
 * other own tile of the folder is shared with, when they are all shared alike and with someone; null
 * when they are not, when there is no other own tile, or when the tile has all of it already.
 */
export function audienceOfRest(folder: PinnedFolder, added: string, board: BoardResponse): SharedAlike | null {
  const all = shares.get().value;
  if (!all || parseWidgetRef(added) || tileReach(board.widgets[added]?.manifest) !== 'anyone') return null;
  const others = folder.subTiles.map((s) => s.widget).filter((w) => w !== added && !parseWidgetRef(w) && tileReach(board.widgets[w]?.manifest) === 'anyone');
  if (others.length === 0) return null;
  const audiences = others.map((w) => all.widgets[w] ?? NOBODY);
  const first = audiences[0]!;
  const persons = first.persons ?? [];
  if (persons.length === 0 && first.lists.length === 0 && first.instance === false) return null;
  if (audiences.some((a) => shareKey(a) !== shareKey(first))) return null;
  const has = all.widgets[added] ?? NOBODY;
  const covered =
    persons.every((p) => (has.persons ?? []).some((h) => h.handle === p.handle && h.access === p.access)) &&
    first.lists.every((l) => has.lists.some((h) => h.id === l.id && h.access === l.access)) &&
    (first.instance === false || has.instance === first.instance);
  return covered ? null : { lists: first.lists, persons, instance: first.instance };
}

/** Whether the person is to be asked about a tile that was just put into the folder. */
export const sharedUnlikeFolder = (folder: PinnedFolder, added: string, board: BoardResponse): boolean => audienceOfRest(folder, added, board) !== null;
