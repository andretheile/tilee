// What the assistants know, for the tile that shows it (MemoryTile.tsx): read once for the tile on the board and the
// opened one (reader.ts), and only while one of them is there.

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { notesClient, useNews } from './hub.ts';
import type { KnownPage, Pages, SetKey } from './pages.ts';
import { MemoryNotes, type Known } from './reader.ts';
import type { Surroundings } from './surroundings.ts';

export type { Known } from './reader.ts';

const store = new MemoryNotes(notesClient, errorSentence);

/** Why there is nothing to ask for here, or null where there is: the tile is of a board with a workspace. */
export function withoutAssistant({ board, onHub }: Pick<Surroundings, 'board' | 'onHub'>): string | null {
  if (board?.mode !== 'server') return t('What your assistant knows needs a server with accounts.');
  return onHub ? t('This tile shows what your assistant knows. There is one when your board has an AI.') : null;
}

/**
 * What the assistants know, read while `active` (in view, with the workspace there to answer), again
 * whenever it may have changed. `line`: with the note that stands on the board. `again` tries once more.
 */
export function useKnown({ active, line }: { active: boolean; line: boolean }): Known & { again: () => void } {
  const known = useSyncExternalStore(store.subscribe, store.get);
  const news = useNews();
  useEffect(() => {
    if (active) store.want(line);
  }, [active, news, line]);
  const again = useCallback(() => store.want(line), [line]);
  return { ...known, again };
}

/** The pages of one assistant, or of all of them. */
export function pagesOf(pages: Pages, set: SetKey | undefined): Pages {
  if (set === undefined) return pages;
  const own = new Map<string, KnownPage>();
  for (const page of pages.values()) if (page.set === set) own.set(page.key, page);
  return own;
}
