// Puts sharing where the page shows it: in the settings, and under the answers in the chat. It also gives sharing what
// other areas know. Its pages are in SharingPages.tsx.

import { useEffect, useMemo, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { client } from '../board-client.ts';
import { underAnswer } from '../components/Chat.tsx';
import { NotesShared } from '../components/OthersNotes.tsx';
import { settingsSections } from '../components/settings-entries.ts';
import { ShareCopies } from '../components/ShareCopies.tsx';
import { newFolderOf } from '../folders.ts';
import type { BoardResponse } from '../shared/index.ts';
import { asks, movesWithAsks, PeopleSettings, PreparedAskCards, sharedSections, shares, SurroundingsProvider, type Surroundings } from '../sharing/index.ts';

type State = ReturnType<typeof client.getState>;

settingsSections.add({ entry: 'people', Content: PeopleSettings });
underAnswer.add({ Card: PreparedAskCards, below: true });
sharedSections.add(SharedNotes);
// A question that the person dealt with goes from their notices too.
movesWithAsks.add(() => client.loadNotices());

const useClient = (): State => useSyncExternalStore(client.subscribe, client.getState);

/** What others show the person of their notes; somebody who acts for a page account sees none of the account's. */
function SharedNotes() {
  const state = useClient();
  return state.board?.mode === 'server' && state.actor === null ? <NotesShared state={state} client={client} /> : null;
}

function Copies(props: ComponentProps<Surroundings['Copies']>) {
  const state = useClient();
  return <ShareCopies {...props} client={client} state={state} proposals={state.board?.galleryProposals === true} />;
}

/** What does not change with the state. */
const DOES: Pick<Surroundings, 'contentsOf' | 'finishedTiles' | 'answerTile' | 'Copies'> = {
  contentsOf: async (tile) => (await client.ensureData(tile)).data,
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
      makeFolder: (name, tiles) => client.saveLayout(newFolderOf(board, tiles, name)),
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
