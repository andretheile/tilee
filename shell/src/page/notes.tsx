// Puts the notes where the page shows them: the window with what an assistant knows, the tile Memory, the graph in the place
// of a notebook, "Shared with me", and a card in the gallery. It also gives the notes what other areas know.

import { useMemo, type ReactNode } from 'react';
import { client } from '../board-client.ts';
import { beginAnew, openOn, openOnMessage, openTileChat, send } from '../chat/index.ts';
import { ownCards } from '../components/OwnCards.tsx';
import { PersonField } from '../components/SharePerson.tsx';
import { sharedSections } from '../components/Sharing.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { MemoryBody, TileGraph } from '../components/Tile.tsx';
import { PlaybookBody, usePlaybooks } from '../day/index.ts';
import { t } from '../i18n/index.ts';
import { InstructionsOf, KnowsDialog, memoryCard, MemoryTile, NotebookGraph, NotesShared, PersonToShow, SurroundingsProvider, type Surroundings } from '../notes/index.ts';
import { KnowsWindow } from '../parts/knows-window.ts';
import { kept, useKept } from '../server/index.ts';
import { shownTitle } from '../tile-names.ts';

type State = ReturnType<typeof client.getState>;

KnowsWindow.fill(KnowsDialog);
MemoryBody.fill(MemoryTile);
TileGraph.fill(NotebookGraph);
sharedSections.add(NotesShared);
ownCards.add({ key: 'memory', ...memoryCard });

PersonToShow.fill(({ onChoose, ...field }) => <PersonField {...field} serverName={client.getState().server} disabled={false} only="view" onShare={async (handle) => onChoose(handle)} />);

InstructionsOf.fill(({ tiles, titled }) => {
  const { playbooks, error } = usePlaybooks();
  const theirs = playbooks?.filter((playbook) => tiles.includes(playbook.widget)) ?? [];
  if (error) {
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    );
  }
  if (playbooks === null) return <LoadingRows />;
  if (theirs.length === 0) return <p className="field-hint">{t('None. Your builder writes them when a tile needs them.')}</p>;
  return theirs.map((playbook) => (
    <div key={playbook.widget} className="knows-instructions">
      {titled && <h4>{playbook.title}</h4>}
      <PlaybookBody playbook={playbook} />
    </div>
  ));
});

const tileChats = kept('GET /api/chat/tiles');

/** What does not change with the state. */
const DOES: Omit<Surroundings, 'board' | 'onHub' | 'acting' | 'tileChats' | 'titleOfShared'> = {
  loadTileChats: () => tileChats.load(),
  askAssistant: async (set, title, text) => {
    const conversation = set === null ? 'assistant' : (await openTileChat(set, title)).conversation;
    await send(text, conversation);
    openOn(conversation);
  },
  showAnswer: openOnMessage,
  newConversation: beginAnew,
  tileData: { hear: (tile, hearer) => client.subscribeData(tile, hearer), load: (tile) => client.ensureData(tile) },
  putOnBoard: (tile) => client.putOnBoard(tile, client.getState().board!.widgets[tile]!.manifest.size),
  showTile: (tile) => client.showTile(tile),
  answered: () => void kept('GET /api/notices').load(),
};

/** Everything of a signed-in person's page, with the notes in it. */
export function WithNotes({ state, children }: { state: State; children: ReactNode }) {
  const { board, workspaceMode, actor, shared } = state;
  const chats = useKept(tileChats).value?.tileChats ?? null;
  const around = useMemo(
    (): Surroundings => ({
      ...DOES,
      board,
      onHub: workspaceMode === 'hub',
      acting: actor !== null,
      tileChats: chats,
      titleOfShared: (ref) => shownTitle(shared?.widgets.find((widget) => widget.ref === ref)?.manifest),
    }),
    [board, workspaceMode, actor, chats, shared],
  );
  return <SurroundingsProvider value={around}>{children}</SurroundingsProvider>;
}
