// The look of the page while a board loads.

import { WAITING_THEME } from '../parts/hooks.ts';
import type { ThemeFile } from '../shared/index.ts';
import { modeShownLast } from './board-shown.ts';

/** The standard look, light or dark as the board was that showed in this browser last: the first script says the same (early.ts). */
export const BOARD_WAITING: ThemeFile = { ...WAITING_THEME, mode: modeShownLast() ?? 'auto' };
