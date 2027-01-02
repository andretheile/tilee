// The board as the page shows it: the person's own with what they changed a moment ago, in the look they choose or try.
// The published one shows what was published, and nothing else.

import { madeOf, type Read } from '../parts/store.ts';
import { loadPicture, shownTheme, themeSeen, triedLook, tryLook } from '../look/index.ts';
import type { BoardResponse } from '../server/index.ts';
import { shownLayout } from './arrangement.ts';
import { board, boardView, showView, whenBoardCame } from './loaded.ts';

whenBoardCame(({ board, before }) => {
  themeSeen(board);
  if (!before && board.mode === 'server') void loadPicture();
});
// A look is tried on the person's own board.
triedLook.subscribe(() => triedLook.get() !== null && showView('draft'));
boardView.subscribe(() => boardView.get() === 'published' && tryLook(null));

const theme = shownTheme(board);

/** The same object as long as nothing of it changes, however often the page is drawn. */
export const shownBoard: Read<BoardResponse | null> = madeOf([board, theme, shownLayout], (now, theme, layout) => {
  if (!now || !theme || !layout || now.view === 'published') return now;
  return theme === now.theme && layout === now.board ? now : { ...now, theme, board: layout };
});
