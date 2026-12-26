// What the hub says of the gallery while the page is open. Whoever shows some of it asks again when a number is another.

import { store } from '../parts/store.ts';
import { hear, whenMissed } from '../server/index.ts';

const library = store(0);
const looks = store(0);
const copies = store<Readonly<Record<string, number>>>({});

const changed = () => library.set(library.get() + 1);
hear('library', changed);
whenMissed(changed);
const looksChanged = () => looks.set(looks.get() + 1);
hear('gallery-looks', looksChanged);
whenMissed(looksChanged);
hear<{ widget: string }>('offers', ({ widget }) => copies.set({ ...copies.get(), [widget]: (copies.get()[widget] ?? 0) + 1 }));

/** How often something in the gallery changed. */
export const useLibraryNews = library.use;

/** How often the looks to take changed. */
export const useLooksNews = looks.use;

/** How often the tile's copy for others was made anew. */
export const useCopyNews = (tile: string): number => copies.use()[tile] ?? 0;
