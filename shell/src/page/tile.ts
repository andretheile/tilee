// What the tiles stand on, on a page with a board: the person's board with what the page knows of it, and what else can
// be done there for a tile. The tiles themselves know nothing of who gives it (tile/around.ts).

import { useEffect } from 'react';
import { client } from '../board-client.ts';
import { boardView, loadBoard, showBoard, takeOffBoard, type Came } from '../board/index.ts';
import { holdReload } from '../page-build.ts';
import { sayOverBoard } from '../parts/board-notice.ts';
import { toChat } from '../parts/to-chat.ts';
import { signedOut } from '../server/index.ts';
import { changesWait, loadProposals, standOn } from '../tile/index.ts';

const now = client.getState;

standOn({
  subscribe: client.subscribe,
  board: () => now().board,
  view: boardView.get,
  me: () => now().me?.handle ?? null,
  actor: () => now().actor,
  onHub: () => now().workspaceMode === 'hub',
  hasBuilder: () => now().workspaceMode !== 'hub' && !now().noBuilder,
  show: (board) => showBoard(() => board as Came['board']),
  refresh: loadBoard,
  takeOff: takeOffBoard,
  say: (message, tone) => sayOverBoard({ about: 'data', message, ...(tone && { tone }) }),
  signedOut,
  giveFiles: (tile, chat, files) => toChat.takeFiles(tile, chat, files),
  readAgain: (made) => client.askProposedAgain(made),
});

holdReload(changesWait);

/** What was proposed for the tiles of `account`, from the first moment that its board shows. */
export function useProposals(account: string | null): void {
  useEffect(() => {
    if (account !== null) void loadProposals();
  }, [account]);
}
