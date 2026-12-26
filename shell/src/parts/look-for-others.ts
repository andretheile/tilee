// The window that gives a look of the person's own to others. The settings open it; the gallery has it (page/gallery.tsx).

import type { OwnLook } from '../shared/index.ts';
import { place } from './offers.ts';

export const LookForOthers = place<{ look: OwnLook; onClose: () => void }>();
