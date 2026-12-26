// Puts the workbench where the page shows it: on the person's own tiles, in the gallery, and over any page while a tile connects a service.

import { useEffect } from 'react';
import { useWithEachBoard } from '../board/index.ts';
import { useSoon } from '../parts/hooks.ts';
import type { BoardResponse } from '../server/index.ts';
import { ownCards } from '../gallery/index.ts';
import { tileOffers } from '../tile/index.ts';
import { wall } from '../parts/wall.ts';
import {
  ConnectScript,
  jobs,
  loadWorkbench,
  lookForConnect,
  scriptCard,
  useOnTile,
} from '../workbench/index.ts';

tileOffers.add(useOnTile);
ownCards.add({ key: 'script', ...scriptCard });

const needJobs = () => void jobs.need();

/** What a signed-in person's page has of it from the start, and the window of a script that connects a tile's service, which shows over any page. */
export function Workbench({ board }: { board: BoardResponse }) {
  const server = board.mode === 'server';
  useSoon(loadWorkbench, server && !wall);
  // A script that is under way shows its dialog again after a reload.
  useEffect(() => {
    if (server) void lookForConnect();
  }, [server]);
  // Every page has the jobs: a tile shows its own, and the notices name them. Tried again with each board until they are there.
  useWithEachBoard(needJobs, server);
  return !wall && server && <ConnectScript />;
}
