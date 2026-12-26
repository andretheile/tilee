// Puts the notes where the page shows them: the window with what an assistant knows, the tile Memory, the graph in the place
// of a notebook, "Shared with me", and a card in the gallery. It also gives the notes what other areas know. What shows only
// once somebody opens it comes after the board (notes-opened.tsx).

import { useEffect, useMemo, type ReactNode } from 'react';
import { beginAnew, openOn, openOnMessage, openTileChat, send } from '../chat/index.ts';
import { chunk, loadSoon } from '../chunks.ts';
import { session } from '../entry/index.ts';
import { ownCards } from '../gallery/index.ts';
import { memoryCard, MemoryTile, SurroundingsProvider, type Surroundings } from '../notes/index.ts';
import { KnowsWindow } from '../parts/knows-window.ts';
import { latePart, lateWindow } from '../parts/Late.tsx';
import { kept, useKept, type BoardResponse } from '../server/index.ts';
import { MemoryBody, shownTitle, TileGraph } from '../tile/index.ts';
import { shared, sharedSections } from '../sharing/index.ts';
import { wall } from '../wall.ts';

const loadOpened = chunk(() => import('./notes-opened.tsx'));

KnowsWindow.fill(lateWindow(loadOpened, (notes) => notes.KnowsDialog));
const MemoryOpen = latePart(loadOpened, (notes) => notes.MemoryOpen, { className: 'memory' });
MemoryBody.fill(({ as, onOpen }) => (as === 'opened' ? <MemoryOpen /> : <MemoryTile as={as} onOpen={onOpen} />));
TileGraph.fill(latePart(loadOpened, (notes) => notes.NotebookGraph, { className: 'notebook-graph' }));
sharedSections.add(SharedNotes);
ownCards.add({ key: 'memory', ...memoryCard });

const NotesShared = latePart(loadOpened, (notes) => notes.NotesShared, { quiet: true });
export const NotesOfDialog = lateWindow(loadOpened, (notes) => notes.NotesOfDialog);
export const NoNotesDialog = lateWindow(loadOpened, (notes) => notes.NoNotesDialog);

/** Whoever acts for a page account neither shows notes to others nor is shown any. */
function SharedNotes() {
  return session.use().acting ? null : <NotesShared />;
}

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
};

/** Everything of a signed-in person's page, with the notes in it. */
export function WithNotes({ board, children }: { board: BoardResponse; children: ReactNode }) {
  const { onHub, acting } = session.use();
  const theirs = useKept(shared).value;
  const chats = useKept(tileChats).value?.tileChats ?? null;
  const around = useMemo(
    (): Surroundings => ({
      ...DOES,
      board,
      onHub,
      acting,
      tileChats: chats,
      titleOfShared: (ref) => shownTitle(theirs?.widgets.find((widget) => widget.ref === ref)?.manifest),
    }),
    [board, onHub, acting, chats, theirs],
  );
  // There for the first press. A wall opens none of it.
  useEffect(() => (board.mode === 'server' && !wall ? loadSoon(loadOpened) : undefined), [board.mode]);
  return <SurroundingsProvider value={around}>{children}</SurroundingsProvider>;
}
