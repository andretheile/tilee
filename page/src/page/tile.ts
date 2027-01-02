// What the tiles stand on, on a page with a board: the person's board with what the page knows of it, and what else can
// be done there for a tile. The tiles themselves know nothing of who gives it (tile/around.ts).

import { useEffect } from 'react';
import { board, boardView, loadBoard, showBoard, takeOffBoard, type Came } from '../board/index.ts';
import { account, session } from '../entry/index.ts';
import { holdReload } from '../parts/page-build.ts';
import { sayOverBoard } from '../parts/board-notice.ts';
import { changesWait, loadProposals, standOn } from '../tile/index.ts';

standOn({
  subscribe: (hearer) => {
    const ends = [board, boardView, account].map((one) => one.subscribe(hearer));
    return () => ends.forEach((end) => end());
  },
  board: board.get,
  view: boardView.get,
  me: () => account.get().value?.user.handle ?? null,
  actor: () => account.get().value?.actor ?? null,
  onHub: () => session.get().onHub,
  hasBuilder: () => !session.get().onHub && !session.get().noBuilder,
  show: (now) => showBoard(() => now as Came['board']),
  refresh: loadBoard,
  takeOff: takeOffBoard,
  say: (message, tone) => sayOverBoard({ about: 'data', message, ...(tone && { tone }) }),
});

holdReload(changesWait);

/** What was proposed for the tiles of `account`, from the first moment that its board shows. */
export function useProposals(account: string | null): void {
  useEffect(() => {
    if (account !== null) void loadProposals();
  }, [account]);
}
