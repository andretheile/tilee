// What the chat has of the areas beside it, which the page gives it (page/chat.tsx).

import { held, useHeld } from '../parts/held.ts';
import { doneElsewhere } from '../parts/offers.ts';
import type { SettingsSpot } from '../words/settings-place.ts';
import type { BoardResponse } from '../server/index.ts';

/** The board as the page shows it; null until it is there. It is for what goes on while the chat is closed, too. */
export const shownBoard = held<BoardResponse | null>(null);
export const useShownBoard = (): BoardResponse | null => useHeld(shownBoard);

export const page = doneElsewhere<{
  /** What a page of the settings is called and how it opens, a hook; null where this person has none of that name. */
  useSettingsPage: () => (name: string) => { spot: SettingsSpot; title: string; open: () => void } | null;
}>();
