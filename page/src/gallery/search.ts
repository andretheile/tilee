// Which cards the gallery shows: the filter by kind, and the search by words.

import type { GalleryIdea, GalleryLook, LibraryEntry } from '../server/index.ts';

/**
 * Words that say nothing about a widget, as the hub counts a search by words
 * (docs/test-vectors/gallery.json has them for both).
 */
export const FILLER_WORDS: ReadonlySet<string> = new Set(
  (
    'a an and the for of to in on my me i you please can could would build make create want need show widget tile board some something new ' +
    'ein eine einen einem einer der die das den dem des und für fur mit mein meine meinen mir mich ich du bitte bau baue bauen mach mache machen ' +
    'zeig zeige brauche möchte will hätte gern etwas was neues neu kannst'
  ).split(' '),
);

/** The counted words of a search: as the hub's search by words takes them. */
export function searchWords(q: string): string[] {
  return [...new Set((q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !FILLER_WORDS.has(w)))];
}

/** Whether every counted word of the search is in one of the texts. A search of filler words alone fits everything. */
function wordsIn(q: string, texts: readonly string[]): boolean {
  const text = texts.join(' ').toLowerCase();
  return searchWords(q).every((word) => text.includes(word));
}

/** Whether an idea fits a search: the page filters the ideas itself. */
export const ideaMatches = (idea: GalleryIdea, q: string): boolean => wordsIn(q, [idea.title, idea.text, idea.ask, idea.needs ?? '']);

/** Whether a card fits a search that the page filters itself: the gallery for visitors asks no search of the hub. */
export const entryMatches = (entry: Pick<LibraryEntry, 'title' | 'description' | 'tags'>, q: string): boolean => wordsIn(q, [entry.title, entry.description, ...entry.tags]);

export type GalleryFilter = 'all' | 'starters' | 'people' | 'galleries' | 'looks' | 'ideas';

/** The kinds that are not tiles: the page has them beside the hub's list, and filters them itself. */
export const NO_TILES: ReadonlySet<GalleryFilter> = new Set(['looks', 'ideas']);

/** The entries a filter shows, in the hub's order (people's newest first, then the starters, then the galleries' ideas; or best first). */
export function entriesFor<T extends Pick<LibraryEntry, 'starter' | 'gallery'>>(filter: GalleryFilter, entries: readonly T[]): T[] {
  if (NO_TILES.has(filter)) return [];
  if (filter === 'starters') return entries.filter((e) => e.starter);
  if (filter === 'people') return entries.filter((e) => !e.starter && !e.gallery);
  if (filter === 'galleries') return entries.filter((e) => e.gallery);
  return [...entries];
}

/** `made`: what the gallery's tiles are called. An idea that somebody made into a tile has its name, and the tile stands for both. */
export function ideasFor(filter: GalleryFilter, ideas: readonly GalleryIdea[], q: string, made: ReadonlySet<string> = new Set()): GalleryIdea[] {
  if (filter !== 'all' && filter !== 'ideas') return [];
  return ideas.filter((idea) => !made.has(idea.id) && ideaMatches(idea, q));
}

/** By what it is called and says of itself, and who it is from. */
export function looksFor(filter: GalleryFilter, looks: readonly GalleryLook[], q: string): GalleryLook[] {
  if (filter !== 'all' && filter !== 'looks') return [];
  return looks.filter(({ title, description, by }) => wordsIn(q, [title, description, by]));
}
