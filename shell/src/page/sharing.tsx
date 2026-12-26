// Puts sharing where the page shows it: at the tiles, in the settings, and under the answers in the chat. It also gives sharing what
// other areas know. Its pages are in SharingPages.tsx.

import { useEffect, useMemo, type ReactNode } from 'react';
import { underAnswer } from '../chat/index.ts';
import { settingsSections } from '../settings/index.ts';
import { newFolderOf, saveLayout, shownBoard } from '../board/index.ts';
import { useAccount } from '../entry/index.ts';
import { ShareCopies } from '../gallery/index.ts';
import { kept, type BoardResponse } from '../server/index.ts';
import { asks, movesWithAsks, otherServers, PageSettingsPanel, PeopleSettings, PeopleStep, PreparedAskCards, shares, SurroundingsProvider, useQuestions, useWhoSees, type Surroundings } from '../sharing/index.ts';
import { PeopleStep as PlaceOfPeopleStep, tileOffers, tileQuestions } from '../tile/index.ts';

settingsSections.add({ entry: 'page', Content: () => <PageSettingsPanel picture={shownBoard.use()?.theme.background.kind === 'image'} /> });
settingsSections.add({ entry: 'people', Content: PeopleSettings });
underAnswer.add({ at: 'asks', OfRun: PreparedAskCards });
tileOffers.add(useWhoSees);
tileQuestions.fill({ useQuestions });
PlaceOfPeopleStep.fill(PeopleStep);
// A question that the person dealt with goes from their notices too.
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

/** Everything of a signed-in person's page, with sharing in it. */
export function WithSharing({ board, children }: { board: BoardResponse; children: ReactNode }) {
  // The badges and the questions at the tiles need both from the start; one that did not come is asked for with the next board.
  useEffect(() => {
    if (board.mode !== 'server') return;
    for (const one of [shares, asks]) if (one.get().value === null) void one.load();
  }, [board]);
  const reachesOthers = useAccount()?.otherServers === true;
  useEffect(() => {
    if (reachesOthers) void otherServers.load();
  }, [reachesOthers]);
  return <SurroundingsProvider value={useAround(board)}>{children}</SurroundingsProvider>;
}
