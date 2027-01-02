// Which tile of the gallery stands open, to be tried (OpenedEntry.tsx). The address says it (`?try=<id>`), as it says
// every opened tile: a reload or a link shows the same, and Back (a phone's back gesture) closes it.

import { goBack, navigate, pushedEntry, replaceSearch, searchWith, useSearch } from '../parts/hooks.ts';
import { samePlace } from '../parts/kept-place.ts';

const PART = 'try';
/** The marker of the history entry that opening a tile pushed. */
const TRY_ENTRY = 'try';

const triedIn = (search: string): string | null => new URLSearchParams(search).get(PART);

/** Whether the entry's tile stands open. */
export const useTrying = (id: string): boolean => triedIn(useSearch()) === id;

/** The entry whose tile stands open; null for none. */
export const useTried = (): string | null => triedIn(useSearch());

export function openTry(id: string): void {
  navigate(`${window.location.pathname}${searchWith(PART, id)}`, { state: { ...samePlace(), [TRY_ENTRY]: true }, scroll: false });
}

/** Closes it: back over the entry its opening pushed, else (a link opened it) in place. Does nothing where none is open any more. */
let closing = false;
export function closeTry(): void {
  if (closing || triedIn(window.location.search) === null) return;
  if (!pushedEntry(TRY_ENTRY)) return replaceSearch(searchWith(PART, null));
  closing = true;
  window.addEventListener('popstate', () => (closing = false), { once: true });
  goBack();
}
