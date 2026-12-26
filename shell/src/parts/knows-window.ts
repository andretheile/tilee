// The window with everything one assistant knows and is told. The menus of a tile and of a folder open it, and the head of
// the chat; the notes have it (page/notes.tsx).

import { place } from './offers.ts';

/** `set`: whose notes, by the key of a tile or a folder; null is the board's assistant. */
export const KnowsWindow = place<{ set: string | null; onClose: () => void }>();
