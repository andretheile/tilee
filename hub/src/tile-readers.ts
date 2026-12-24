// Whose something reads which tiles, such as a person's rules (fits.ts) or their lines on the phone
// (line-tells.ts), kept both ways: every write to any tile asks for its readers, who are few or none,
// however many people there are. A tile is `owner/widget`, its owner by their id.

import type { DatabaseSync } from 'node:sqlite';
import { tileIn } from './account-ids.ts';

/** The tile that `user` calls `widget`: one of their own, or `@owner/name`. */
export function tilePlace(db: DatabaseSync, user: string, widget: string): string {
  const ref = tileIn(db, widget);
  return ref ? `${ref.owner}/${ref.name}` : `${user}/${widget}`;
}

export class TileReaders {
  readonly #reads = new Map<string, ReadonlySet<string>>();
  /** By tile, and by the owner alone. */
  readonly #readers = new Map<string, Set<string>>();

  /** What `user` reads from now on, in place of what they read before; nothing with no tile. */
  set(user: string, tiles: ReadonlySet<string>): void {
    for (const key of this.#keys(this.#reads.get(user))) {
      const readers = this.#readers.get(key)!;
      readers.delete(user);
      if (readers.size === 0) this.#readers.delete(key);
    }
    if (tiles.size > 0) this.#reads.set(user, tiles);
    else this.#reads.delete(user);
    for (const key of this.#keys(tiles)) {
      const readers = this.#readers.get(key);
      if (readers) readers.add(user);
      else this.#readers.set(key, new Set([user]));
    }
  }

  /** Who reads the tile `owner/widget`, or, for an owner alone, any tile of theirs. */
  of(tileOrOwner: string): Iterable<string> {
    return this.#readers.get(tileOrOwner) ?? [];
  }

  #keys(tiles: ReadonlySet<string> = new Set()): Set<string> {
    return new Set([...tiles].flatMap((tile) => [tile, tile.slice(0, tile.indexOf('/'))]));
  }
}
