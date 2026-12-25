// The graph in the place of an opened tile that asked for it (`board.openGraph`), such as the starter
// Notebook: the person's own notes, out of the tile's data, and what their assistants know, as one picture
// (MemoryOpen.tsx, notebook.ts).
//
// It is the page's and never the tile's, because the notes of the assistants are for the person alone: the
// tile's own page stays behind it, out of sight, and is told nothing but which of its own notes to open.
// Somebody the tile is shared with has it without this, and so has a public link. It needs no AI: without
// one it shows the person's notes.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DataEntry } from '../data-source.ts';
import { focusByPage } from '../focus.ts';
import { t } from '../i18n/index.ts';
import { MemoryOpen } from './MemoryOpen.tsx';
import { notesIn } from './notebook.ts';
import { useSurroundings } from './surroundings.ts';
import { forgetPlace, type Notebook } from './way.ts';

export function NotebookGraph({ tile, at, onClose, onOpen }: Omit<Notebook, 'notes'>) {
  const { tileData } = useSurroundings();
  const [entry, setEntry] = useState<DataEntry | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let here = true;
    const off = tileData.hear(tile, setEntry);
    tileData.load(tile).then((first) => here && setEntry(first), () => {});
    return () => {
      here = false;
      off();
    };
  }, [tileData, tile]);
  // The keyboard was in the tile's page, which is out of reach now.
  useEffect(() => {
    if (root.current) focusByPage(root.current, { preventScroll: true });
  }, []);
  const notes = useMemo(() => notesIn(entry?.data), [entry]);
  const close = () => {
    forgetPlace();
    onClose();
  };
  const open = (id: string) => {
    forgetPlace();
    onOpen(id);
  };
  return (
    <div className="notebook-graph" ref={root} tabIndex={-1} role="group" aria-label={t('Graph of your notes')}>
      {entry && <MemoryOpen notebook={{ tile, notes, at, onClose: close, onOpen: open }} />}
    </div>
  );
}
