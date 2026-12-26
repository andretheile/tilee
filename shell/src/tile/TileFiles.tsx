// A file for a tile: "Add from a file…" in its menu, or a file dropped on it. One of a kind that the tile
// reads by itself (`intake` in its widget.json) is read by its own script in the workspace, without the
// assistant (file-reading.ts). Any other opens the tile's chat with the file attached and a request in the
// field (`toChat.takeFiles`): the person sends it, and the assistant reads it. Either way what was read is
// proposed (Proposed.tsx). Nothing here reads the file.
//
// A drag over the tile's own frame is the frame's, so the tile base says when a file is over a tile that
// takes none itself (`board:file-drag`), and the drop field is laid over the tile. It goes again when
// the file leaves, or when nothing is dragged over it any more.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PaperclipIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { toChat } from '../parts/to-chat.ts';
import { uploadFile } from '../parts/upload.ts';
import type { BoardResponse } from '../server/index.ts';
import { folderByKey, folderName, intakeTakes } from '../shared/index.ts';
import { useAround } from './around.ts';
import { readFile } from './file-reading.ts';
import { shownTitle } from './names.ts';

/** A drag says that it goes on several times a second; without a word for this long it is over. */
const DRAG_ENDED_MS = 1000;

interface TileFiles {
  /** Opens the browser's window to choose files, on a phone its camera and pictures too. */
  choose: () => void;
  /** A file is dragged over the tile. */
  over: () => void;
  /** What the tile's box listens to. */
  drag: Pick<React.DOMAttributes<HTMLElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>;
  /** The hidden field for the files, and the drop field while a file is over the tile. */
  field: React.ReactNode;
}

/** Files from outside the page: a picture dragged within one says that it is a file too, and comes with its HTML. */
const hasFiles = ({ dataTransfer: { types } }: React.DragEvent): boolean => types.includes('Files') && !types.includes('text/html');

/** Null where the tile takes no file: `can` is the tile's part of it, the rest is the account's. */
export function useTileFiles(board: BoardResponse, name: string, folder: string | null, can: boolean): TileFiles | null {
  const onHub = useAround((page) => page.onHub());
  const input = useRef<HTMLInputElement>(null);
  const [dragged, setDragged] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const over = useCallback(() => {
    setDragged(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDragged(false), DRAG_ENDED_MS);
  }, []);
  const out = () => {
    window.clearTimeout(timer.current);
    setDragged(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Without a workspace there is no assistant to read it.
  if (!can || onHub) return null;
  const titleOf = (widget: string) => shownTitle(board.widgets[widget]?.manifest) ?? widget;
  const inFolder = folder === null ? null : folderByKey(board.board.pinned, folder);
  const chat = inFolder && folder !== null ? { key: folder, title: folderName(inFolder, titleOf) } : { key: name, title: titleOf(name) };
  const intake = board.widgets[name]?.manifest.intake;
  const take = (files: File[]) => {
    const [file] = files;
    if (!file) return;
    if (files.length === 1 && intake && intakeTakes(intake, file.name)) {
      void readFile({ tile: name, name: file.name, given: { file, chat }, again: null }, async () => ({ upload: (await uploadFile(file).done).id }));
    } else void toChat.takeFiles(name, chat, files);
  };
  return {
    choose: () => input.current?.click(),
    over,
    drag: {
      onDragEnter: (event) => hasFiles(event) && (event.preventDefault(), over()),
      onDragOver: (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        over();
      },
      onDragLeave: (event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && out(),
      onDrop: (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        out();
        take([...event.dataTransfer.files]);
      },
    },
    field: (
      <>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          data-testid="tile-file"
          onChange={(event) => {
            take([...(event.target.files ?? [])]);
            // The same file can be chosen again.
            event.target.value = '';
          }}
        />
        {dragged && (
          <div className="chat-drop" aria-hidden="true" data-testid="tile-drop">
            <PaperclipIcon size={18} />
            <span>{t('Drop it here for “{title}”', { title: titleOf(name) })}</span>
          </div>
        )}
      </>
    ),
  };
}
