// What the tiles stand on, on a page with a board: the person's board with what the page knows of it, and what else can
// be done there for a tile. The tiles themselves know nothing of who gives it (tile/around.ts).

import { useEffect } from 'react';
import { uploadFile } from '../attachments.ts';
import { client } from '../board-client.ts';
import { loadProposals, standOn } from '../tile/index.ts';

const now = client.getState;

standOn({
  subscribe: client.subscribe,
  board: () => now().board,
  view: () => now().view,
  shared: () => now().shared,
  me: () => now().me?.handle ?? null,
  actor: () => now().actor,
  onHub: () => now().workspaceMode === 'hub',
  loadShared: () => client.loadShared(),
  show: (board) => client.showBoard(board),
  refresh: () => client.refreshBoard(),
  say: (message, tone) => client.say(message, tone),
  signedOut: () => client.sessionOver(),
  upload: async (file) => (await uploadFile(file, () => {}).done).id,
  giveFiles: (tile, chat, files) => client.takeFiles(tile, chat, files),
  readAgain: (made) => client.askProposedAgain(made),
});

/** What was proposed for the tiles of `account`, from the first moment that its board shows. */
export function useProposals(account: string | null): void {
  useEffect(() => {
    if (account !== null) void loadProposals();
  }, [account]);
}
