// Puts sharing where the page shows it: in the settings, and under the answers in the chat. It also gives sharing what
// other areas know. Its pages are in SharingPages.tsx.

import { useEffect, useMemo, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { client } from '../board-client.ts';
import { saveLayout } from '../board/index.ts';
import { underAnswer } from '../chat/index.ts';
import { settingsSections } from '../components/settings-entries.ts';
import { ShareCopies } from '../components/ShareCopies.tsx';
import { newFolderOf } from '../folders.ts';
import { kept } from '../server/index.ts';
import type { BoardResponse } from '../shared/index.ts';
import { asks, movesWithAsks, PeopleSettings, PreparedAskCards, shares, SurroundingsProvider, type Surroundings } from '../sharing/index.ts';
import { ensureData } from '../tile/index.ts';

type State = ReturnType<typeof client.getState>;

settingsSections.add({ entry: 'people', Content: PeopleSettings });
underAnswer.add({ at: 'asks', OfRun: PreparedAskCards });
// A question that the person dealt with goes from their notices too.
movesWithAsks.add(() => kept('GET /api/notices').load());

const useClient = (): State => useSyncExternalStore(client.subscribe, client.getState);

function Copies(props: ComponentProps<Surroundings['Copies']>) {
  const state = useClient();
  return <ShareCopies {...props} client={client} state={state} proposals={state.board?.galleryProposals === true} />;
}

/** What does not change with the state. */
const DOES: Pick<Surroundings, 'contentsOf' | 'finishedTiles' | 'answerTile' | 'Copies'> = {
  contentsOf: async (tile) => (await ensureData(tile)).data,
  finishedTiles: () => client.publishedNames(),
  answerTile: (tile, answer) => client.answerPeople(tile, answer),
  Copies,
};

function useAround(board: BoardResponse, { me, server, workspaceMode, noBuilder }: State): Surroundings {
  return useMemo(
    () => ({
      ...DOES,
      handle: board.user ?? '',
      name: me?.name ?? null,
      server,
      board,
      hasBuilder: workspaceMode !== 'hub' && !noBuilder,
      makeFolder: async (name, tiles) => void (await saveLayout(newFolderOf(board, tiles, name))),
    }),
    [board, me, server, workspaceMode, noBuilder],
  );
}

/** Everything of a signed-in person's page, with sharing in it. */
export function WithSharing({ board, state, children }: { board: BoardResponse; state: State; children: ReactNode }) {
  // The badges and the questions at the tiles need both from the start; one that did not come is asked for with the next board.
  useEffect(() => {
    if (board.mode !== 'server') return;
    for (const one of [shares, asks]) if (one.get().value === null) void one.load();
  }, [board]);
  return <SurroundingsProvider value={useAround(board, state)}>{children}</SurroundingsProvider>;
}
