// What the hub says of the gallery while the page is open. Whoever shows some of it asks again when a number is another.

import { held, useHeld } from '../parts/held.ts';
import { hear, whenMissed } from '../server/index.ts';

const library = held(0);
const looks = held(0);
const copies = held<Readonly<Record<string, number>>>({});

const changed = () => library.set(library.get() + 1);
hear('library', changed);
whenMissed(changed);
const looksChanged = () => looks.set(looks.get() + 1);
hear('gallery-looks', looksChanged);
whenMissed(looksChanged);
hear<{ widget: string }>('offers', ({ widget }) => copies.set({ ...copies.get(), [widget]: (copies.get()[widget] ?? 0) + 1 }));

/** How often something in the gallery changed. */
export const useLibraryNews = (): number => useHeld(library);

/** How often the looks to take changed. */
export const useLooksNews = (): number => useHeld(looks);

/** How often the tile's copy for others was made anew. */
export const useCopyNews = (tile: string): number => useHeld(copies)[tile] ?? 0;
