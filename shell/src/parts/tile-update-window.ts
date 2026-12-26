// The window that updates a tile to the newest version of what it was taken from. A notice opens it; the gallery has it
// (page/gallery.tsx).

import { place } from './offers.ts';

/** `title`: what the tile is called now. */
export const TileUpdateWindow = place<{ widget: string; title: string; onClose: () => void }>();
