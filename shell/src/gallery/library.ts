// What a person here can take, as the hub has it. A starter, an idea and their examples come in the page's language.

import { language } from '../i18n/index.ts';
import { ask, type GalleryIdea, type LibraryEntry, type LibraryEntryFull, type LibraryFound, type VisitorEntry } from '../server/index.ts';

/** Every entry and starter (people's newest first, then the starters), or with `q` what the hub finds for it. */
export const libraryEntries = async (q?: string): Promise<LibraryFound[]> => (await ask('GET /api/library', { query: { lang: language(), q } })).entries;

/** One of them with its files and its example; 404 `unknown_entry` when it is gone. */
export const libraryEntry = (id: string): Promise<LibraryEntryFull> => ask('GET /api/library/{id}', { id, query: { lang: language() } });

/** The ideas in words: what somebody could ask their builder for. */
export const galleryIdeas = async (): Promise<GalleryIdea[]> => (await ask('GET /api/gallery/ideas', { query: { lang: language() } })).ideas;

/** What a visitor without an account sees, on a server where anyone may register; the same for everyone. */
export const visitorEntries = async (): Promise<VisitorEntry[]> => (await ask('GET /api/visitors/gallery', { query: { lang: language() } })).entries;

/** Withdraws the person's own entry; copies that others took stay with them. */
export const withdrawEntry = (id: string): Promise<unknown> => ask('DELETE /api/library/{id}', { id });

/** The entries with their files and examples that this page loaded, by id, version and language. */
const loaded = new Map<string, Promise<LibraryEntryFull>>();

/** An entry of the list with its files and its example, loaded once. */
export function loadFull(entry: Pick<LibraryEntry, 'id' | 'version'>): Promise<LibraryEntryFull> {
  const key = `${entry.id}@${entry.version}@${language()}`;
  let loading = loaded.get(key);
  if (!loading) {
    loading = libraryEntry(entry.id);
    loading.catch(() => loaded.delete(key));
    loaded.set(key, loading);
  }
  return loading;
}
