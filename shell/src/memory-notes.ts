// What the assistants know, for the tile that shows it (components/Memory.tsx): read once for the tile on
// the board and the opened one (notes-reader.ts), and kept beside the client while one of them is there.

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { errorSentence, type BoardClient } from './client.ts';
import type { KnownPage, Pages, SetKey } from './memory-map.ts';
import { MemoryNotes, type Known } from './notes-reader.ts';

export type { Known } from './notes-reader.ts';

const kept = new WeakMap<BoardClient, MemoryNotes>();

/**
 * What the assistants know, read while `active` (in view, with the workspace there to answer), again
 * whenever it may have changed. `line`: with the note that stands on the board. `again` tries once more.
 */
export function useKnown(client: BoardClient, { active, line }: { active: boolean; line: boolean }): Known & { again: () => void } {
  let notes = kept.get(client);
  if (!notes) kept.set(client, (notes = new MemoryNotes(client, errorSentence)));
  const store = notes;
  const known = useSyncExternalStore(store.subscribe, store.get);
  const news = useSyncExternalStore(client.subscribe, () => client.getState().notesNews);
  useEffect(() => {
    if (active) store.want(line);
  }, [store, active, news, line]);
  const again = useCallback(() => store.want(line), [store, line]);
  return { ...known, again };
}

/** The pages of one assistant, or of all of them. */
export function pagesOf(pages: Pages, set: SetKey | undefined): Pages {
  if (set === undefined) return pages;
  const own = new Map<string, KnownPage>();
  for (const page of pages.values()) if (page.set === set) own.set(page.key, page);
  return own;
}
