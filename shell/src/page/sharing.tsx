// Puts sharing where the page shows it, at the tiles, and gives it what other areas know. Its pages are in SharingPages.tsx.

import { useEffect, useMemo, type ReactNode } from 'react';
import { newFolderOf, saveLayout, useWithEachBoard } from '../board/index.ts';
import { useAccount } from '../entry/index.ts';
import { loadGallery, ShareCopies } from '../gallery/index.ts';
import { useSoon } from '../parts/hooks.ts';
import { kept, type BoardResponse } from '../server/index.ts';
import { asks, loadSharing, movesWithAsks, otherServers, PeopleStep, shares, SurroundingsProvider, useQuestions, useWhoSees, useWishesFor, wishes, withWindows, type Surroundings } from '../sharing/index.ts';
import { PeopleStep as PlaceOfPeopleStep, tileOffers, tileQuestions } from '../tile/index.ts';
import { wall } from '../parts/wall.ts';

tileOffers.add(useWhoSees);
tileOffers.add(useWishesFor);
withWindows.add(loadGallery);
tileQuestions.fill({ useQuestions });
PlaceOfPeopleStep.fill(PeopleStep);
// A question or a wish that the person dealt with goes from their notices too.
movesWithAsks.add(() => kept('GET /api/notices').load());

function useAround(board: BoardResponse): Surroundings {
  return useMemo(
    () => ({
      handle: board.user ?? '',
      board,
      makeFolder: async (name, tiles) => void (await saveLayout(newFolderOf(board, tiles, name))),
      Copies: ShareCopies,
    }),
    [board],
  );
}

function needWhoSees(): void {
  for (const one of [shares, asks, wishes]) void one.need();
}

/** Everything of a signed-in person's page, with sharing in it. */
export function WithSharing({ board, children }: { board: BoardResponse; children: ReactNode }) {
  // The badges, the questions and the wishes at the tiles need them from the start; one that did not come is asked for with the next board.
  useWithEachBoard(needWhoSees, board.mode === 'server');
  // A wall opens none of its windows.
  useSoon(loadSharing, board.mode === 'server' && !wall);
  const reachesOthers = useAccount()?.otherServers === true;
  useEffect(() => {
    if (reachesOthers) void otherServers.load();
  }, [reachesOthers]);
  return <SurroundingsProvider value={useAround(board)}>{children}</SurroundingsProvider>;
}
