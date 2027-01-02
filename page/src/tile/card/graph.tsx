import { useState, type ReactNode, type RefObject } from 'react';
import { focusByPage } from '../../parts/focus.ts';
import { useSearch } from '../../parts/hooks.ts';
import type { BoardResponse } from '../../server/index.ts';
import { graphHere, graphShown, setSheetGraph } from '../../parts/sheet.ts';
import { useAround } from '../around.ts';
import { TileGraph } from './places.ts';

/** The graph of a tile's notes in the opened tile's place, which its page asks for. */
export interface GraphOfNotes {
  /** Shows it, with this note in the middle or all of them; none where the tile has none. */
  onGraph: ((note: string | null) => void) | undefined;
  /** The note that the person chose there. */
  openNote: { id: string } | null;
  /** It stands in the place of the tile's page. */
  covers: boolean;
  drawn: ReactNode;
}

/** `opened`: the tile is in its sheet; `framed`: its page is shown there; `article`: the tile. */
export function useGraph(name: string, board: BoardResponse, { opened, framed, article }: { opened: boolean; framed: boolean; article: RefObject<HTMLElement | null> }): GraphOfNotes {
  const acting = useAround((page) => page.actor() !== null);
  const search = useSearch();
  const [at, setAt] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<{ id: string } | null>(null);
  const covers = opened && framed && graphShown(search, board, acting, name);
  const close = (note: string | null) => {
    setSheetGraph(false);
    setAt(null);
    if (note !== null) setOpenNote({ id: note });
    const sheet = article.current?.closest<HTMLElement>('dialog');
    if (sheet) focusByPage(sheet, { preventScroll: true });
  };
  return {
    onGraph:
      opened && graphHere(board, acting)
        ? (note) => {
            setAt(note);
            setSheetGraph(true);
          }
        : undefined,
    openNote,
    covers,
    drawn: covers && <TileGraph tile={name} at={at} onClose={() => close(null)} onOpen={close} />,
  };
}
