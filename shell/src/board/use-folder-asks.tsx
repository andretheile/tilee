// What the page asks before a folder changes, and what it shows of one: a window at a time, over the board.

import { useState, type ReactNode } from 'react';
import { DissolveFolderDialog, PutIntoFolderDialog, RenameFolderDialog } from '../components/FolderDialogs.tsx';
import { dissolved, folderKeyFor, moveIntoFolder, newFolderWith, renamed } from '../folders.ts';
import { t } from '../i18n/index.ts';
import { KnowsWindow } from '../parts/knows-window.ts';
import { kept, useKept } from '../server/index.ts';
import { folderByKey, folderName, isFolder, type BoardResponse } from '../shared/index.ts';
import { ShareFolder, ShareLikeFolder, aboutSharing } from './neighbours.ts';
import type { Arrangement } from './use-arrangement.ts';

/** `put`: into which folder a tile goes. `share-like`: whether a tile that came into a folder is shared as the folder's other tiles are. */
type Asked = { what: 'put'; tile: string } | { what: 'share-like'; tile: string; folder: string } | { what: 'rename' | 'dissolve' | 'share' | 'knows'; folder: string };

interface Options {
  board: BoardResponse;
  arrangement: Arrangement;
  titleOf: (tile: string) => string;
}

export interface FolderAsks {
  ask: (what: Asked) => void;
  /** Puts a tile of the board into a folder. */
  putInto: (tile: string, key: string) => void;
  /** A tile came into a folder: the person is asked once whether it is shared too, where the folder's other tiles are. */
  cameInto: (tile: string, key: string) => void;
  window: ReactNode;
}

const tileChats = kept('GET /api/chat/tiles');

export function useFolderAsks({ board, arrangement: { layout, place }, titleOf }: Options): FolderAsks {
  const [asked, ask] = useState<Asked | null>(null);
  const cameInto = (tile: string, key: string) => {
    const folder = folderByKey(layout, key);
    if (board.mode === 'server' && folder && aboutSharing.unlikeFolder(folder, tile, board)) ask({ what: 'share-like', tile, folder: key });
  };
  const putInto = (tile: string, key: string) => {
    const folder = folderByKey(layout, key);
    if (!folder) return;
    place(moveIntoFolder(layout, tile, key), t('{title} is in the folder “{folder}”.', { title: titleOf(tile), folder: folderName(folder, titleOf) }));
    cameInto(tile, key);
  };
  const putIntoNew = (tile: string, name: string) => {
    const taken = new Set([...Object.keys(board.widgets), ...layout.filter(isFolder).map(({ folder }) => folder)]);
    place(newFolderWith(layout, tile, folderKeyFor(name, taken, tile), name), t('{title} is in the new folder “{folder}”.', { title: titleOf(tile), folder: name }));
  };

  const close = () => ask(null);
  /** The window goes, and what was chosen in it is done; that may ask something more. */
  const then =
    <Chosen extends unknown[]>(run: (...chosen: Chosen) => void) =>
    (...chosen: Chosen) => {
      close();
      run(...chosen);
    };
  const chats = useKept(tileChats).value?.tileChats ?? [];
  const windowOf = (now: Asked): ReactNode => {
    if (now.what === 'put') {
      const folders = layout.filter(isFolder).map((folder) => ({ key: folder.folder, name: folderName(folder, titleOf) }));
      return <PutIntoFolderDialog title={titleOf(now.tile)} folders={folders} onChoose={then((key) => putInto(now.tile, key))} onNew={then((name) => putIntoNew(now.tile, name))} onClose={close} />;
    }
    if (now.what === 'knows') return <KnowsWindow set={now.folder} onClose={close} />;
    const folder = folderByKey(layout, now.folder);
    if (!folder) return null;
    const name = folderName(folder, titleOf);
    switch (now.what) {
      case 'rename':
        return (
          <RenameFolderDialog
            name={name}
            hasCover={folder.cover !== undefined}
            onSave={then((next) => place(renamed(layout, now.folder, next), next ? t('The folder is called “{folder}” now.', { folder: next }) : t('The folder has its cover tile’s name now.')))}
            onClose={close}
          />
        );
      case 'dissolve':
        return (
          <DissolveFolderDialog
            name={name}
            hasChat={chats.some(({ widget }) => widget === now.folder)}
            onDissolve={then(() => place(dissolved(layout, now.folder), t('The folder “{folder}” is dissolved; its tiles are on the board.', { folder: name })))}
            onClose={close}
          />
        );
      case 'share':
        return <ShareFolder folder={folder} name={name} onClose={close} />;
      case 'share-like':
        return <ShareLikeFolder folder={folder} name={name} tile={now.tile} title={titleOf(now.tile)} onClose={close} />;
    }
  };
  return { ask, putInto, cameInto, window: asked && windowOf(asked) };
}
