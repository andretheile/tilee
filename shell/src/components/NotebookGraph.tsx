// The graph in the place of an opened tile that asked for it (`board.openGraph`), such as the starter
// Notebook: the person's own notes, out of the tile's data, and what their assistants know, as one picture
// (Memory.tsx, notebook.ts).
//
// It is the page's and never the tile's, because the notes of the assistants are for the person alone: the
// tile's own page stays behind it, out of sight, and is told nothing but which of its own notes to open.
// Somebody the tile is shared with has it without this, and so has a public link. It needs no AI: without
// one it shows the person's notes.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { BoardResponse } from '../shared/index.ts';
import type { BoardClient, ClientState } from '../client.ts';
import type { DataEntry } from '../data-source.ts';
import { focusByPage } from '../focus.ts';
import { formatDate, t } from '../i18n/index.ts';
import type { OwnNote } from '../memory-map.ts';
import { notesIn, readable } from '../notebook.ts';
import { isGraphSearch } from '../sheet.ts';
import { wall } from '../wall.ts';
import { Facts } from './Facts.tsx';
import { Markdown } from './Markdown.tsx';
import { forgetPlace, MemoryOpen } from './Memory.tsx';

/** What the picture has of the notebook it stands in. */
export interface Notebook {
  /** The tile's name. */
  tile: string;
  notes: readonly OwnNote[];
  /** The note to begin with, or null for everything at once. */
  at: string | null;
  /** The tile itself again, where it was. */
  onClose: () => void;
  /** The tile again, at this note. */
  onOpen: (id: string) => void;
}

/** Whether an opened tile can have the graph in its place here: one of the person's own, on their own board. */
export function graphHere(board: BoardResponse, state: Pick<ClientState, 'actor'>): boolean {
  return !wall && (board.view ?? 'draft') === 'draft' && state.actor === null;
}

/** Whether this opened tile's address shows the graph. */
export const graphShown = (search: string, board: BoardResponse, state: Pick<ClientState, 'actor'>, name: string): boolean =>
  isGraphSearch(search) && graphHere(board, state) && !name.startsWith('@') && (board.widgets[name]?.manifest.kind ?? 'widget') === 'widget';

export function NotebookGraph({ client, board, tile, at, onClose, onOpen }: Omit<Notebook, 'notes'> & { client: BoardClient; board: BoardResponse }) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [entry, setEntry] = useState<DataEntry | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let here = true;
    const off = client.subscribeData(tile, setEntry);
    client.ensureData(tile).then((first) => here && setEntry(first), () => {});
    return () => {
      here = false;
      off();
    };
  }, [client, tile]);
  // The keyboard was in the tile's page, which is out of reach now.
  useEffect(() => {
    if (root.current) focusByPage(root.current, { preventScroll: true });
  }, []);
  const notes = useMemo(() => notesIn(entry?.data), [entry]);
  const close = () => {
    forgetPlace(client);
    onClose();
  };
  const open = (id: string) => {
    forgetPlace(client);
    onOpen(id);
  };
  return (
    <div className="notebook-graph" ref={root} tabIndex={-1} role="group" aria-label={t('Graph of your notes')}>
      {entry && <MemoryOpen client={client} board={board} state={state} notebook={{ tile, notes, at, onClose: close, onOpen: open }} />}
    </div>
  );
}

/** Where a note of the person's own stands, and when it was changed last. */
export function noteFacts(note: OwnNote): (string | null)[] {
  return [note.subject && [note.icon, note.subject].filter(Boolean).join(' '), note.day && t('Edited {day}', { day: formatDate(`${note.day}T00:00:00Z`, { day: 'numeric', month: 'short', timeZone: 'UTC' }) })];
}

/** A note of the person's own, to be read here; it is changed in the tile. `titled`: its title stands above it already. */
export function OwnNoteShown({ note, titled, onOpen }: { note: OwnNote; titled: boolean; onOpen: (id: string) => void }) {
  const text = useMemo(() => readable(note.text).trim(), [note.text]);
  return (
    <section className="own-note" data-testid="own-note" aria-label={t('Your note')}>
      {titled ? (
        <div className="own-note-head">
          <h4>{t('Your note')}</h4>
          <Facts className="knows-entry-meta" of={noteFacts(note)} />
        </div>
      ) : null}
      {text ? (
        <div className="own-note-text" dir="auto">
          <Markdown text={text} />
        </div>
      ) : (
        <p className="field-hint">{t('Nothing stands here yet.')}</p>
      )}
      <button type="button" className="button button-small" onClick={() => onOpen(note.id)}>
        {t('Open this note')}
      </button>
    </section>
  );
}
