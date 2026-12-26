// What the tiles stand on, on a page with a board: the person's board with what the page knows of it, and what else can
// be done there for a tile. The tiles themselves know nothing of who gives it (tile/around.ts).

import { useEffect } from 'react';
import { client } from '../board-client.ts';
import { toChat } from '../parts/to-chat.ts';
import { signedOut } from '../server/index.ts';
import { loadProposals, standOn } from '../tile/index.ts';

const now = client.getState;

standOn({
  subscribe: client.subscribe,
  board: () => now().board,
  view: () => now().view,
  me: () => now().me?.handle ?? null,
  actor: () => now().actor,
  onHub: () => now().workspaceMode === 'hub',
  hasBuilder: () => now().workspaceMode !== 'hub' && !now().noBuilder,
  show: (board) => client.showBoard(board),
  refresh: () => client.refreshBoard(),
  takeOff: (tile) => client.takeOffBoard(tile),
  say: (message, tone) => client.say(message, tone),
  signedOut,
  giveFiles: (tile, chat, files) => toChat.takeFiles(tile, chat, files),
  readAgain: (made) => client.askProposedAgain(made),
});

/** What was proposed for the tiles of `account`, from the first moment that its board shows. */
export function useProposals(account: string | null): void {
  useEffect(() => {
    if (account !== null) void loadProposals();
  }, [account]);
}
