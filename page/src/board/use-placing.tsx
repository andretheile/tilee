// What the menus of the tiles and of the folders offer about where things stand, wherever the person's board can be changed,
// also on a phone and while nothing is arranged.

import { useState, type ReactNode } from 'react';
import { TileColourDialog, useTileColours } from '../look/index.ts';
import { ArrangeIcon, ColourIcon, FolderIcon, FrameIcon, ImageIcon, LeaveIcon, PencilIcon, RemoveIcon } from '../parts/icons.tsx';
import { addToFolder, takeOutOfFolder, withCover, withTile } from './folders.ts';
import { t } from '../i18n/index.ts';
import type { TileMenuEntry } from '../parts/TileMenuPopover.tsx';
import { hasAssistantHere } from '../rules/assistants.ts';
import type { BoardResponse } from '../server/index.ts';
import { entryKey, folderByKey, folderName, folderOf, hasPinnedWidget, type PinnedFolder } from '../shared/index.ts';
import { TileMenu } from '../tile/index.ts';
import { wall } from '../parts/wall.ts';
import { showTile } from './new-tiles.ts';
import type { Arrangement } from './use-arrangement.ts';
import { useFolderAsks } from './use-folder-asks.tsx';
import { useTakenOff } from './use-taken-off.tsx';

interface Options {
  board: BoardResponse;
  /** Without a workspace, on the hub. */
  onHub: boolean;
  arrangement: Arrangement;
  /** It is the person's own board, which they can arrange. */
  can: boolean;
  /** A change can reach it now, also by waking the workspace. */
  online: boolean;
  /** The server has public pages. */
  pages: boolean;
  /** The tiles stand in one column, where they only move up and down. */
  inColumn: boolean;
  /** The folder whose page is open. */
  folder: PinnedFolder | null;
  titleOf: (tile: string) => string;
}

export interface Placing {
  /** Arranging, as an entry of a menu; none while it cannot begin. */
  arrange: TileMenuEntry[];
  /** Everything about where a tile stands, by the folder whose page it is on. */
  ofTile: (tile: string, folder: string | null) => TileMenuEntry[];
  /** The same for an opened tile. `line`: it is a line of a list, on the page of that folder, which has no menu of its own on a touch screen: here is all of it. */
  ofOpened: (tile: string, line: { folder: string | null } | null) => TileMenuEntry[];
  /** A folder's own menu, on its cover and beside its name on its page. */
  folderMenu: (folder: PinnedFolder, inHead?: boolean) => ReactNode;
  /** Puts a tile that is off the board back onto it, at a free place: of the folder that is open, else of the board. */
  putBack: (tile: string) => void;
  /** Puts a tile of the board into a folder. */
  putInto: (tile: string, folder: string) => void;
  /** The notice of a tile just taken off. */
  notice: ReactNode;
  /** The window of what is asked about a folder. */
  window: ReactNode;
}

/** What can be done with a tile on the page of the folder it is in: taking it out, and whether it is the folder's cover. */
function onFolderPage({ layout, place }: Arrangement, titleOf: Options['titleOf'], tile: string, key: string): TileMenuEntry[] {
  const folder = folderByKey(layout, key);
  if (!folder) return [];
  const [title, name] = [titleOf(tile), folderName(folder, titleOf)];
  const out: TileMenuEntry = {
    key: 'take-out',
    label: t('Take out of {folder}', { folder: name }),
    icon: <LeaveIcon size={14} />,
    run: () => place(takeOutOfFolder(layout, tile), t('{title} is back on the board.', { title })),
  };
  if (folder.cover !== tile)
    return [out, { key: 'cover', rare: true, label: t('Show on the cover'), icon: <ImageIcon size={14} />, run: () => place(withCover(layout, key, tile), t('{title} is the cover of “{folder}”.', { title, folder: name })) }];
  if (!folder.groupTitle) return [out];
  return [out, { key: 'page-cover', rare: true, label: t('Make the cover from its tiles'), icon: <FrameIcon size={14} />, run: () => place(withCover(layout, key, null), t('The cover of “{folder}” is made of its tiles.', { folder: name })) }];
}

export function usePlacing({ board, onHub, arrangement, can, online, pages, inColumn, folder: opened, titleOf }: Options): Placing {
  const { layout, on: arranging, ofPage, place } = arrangement;
  const { ask, putInto, cameInto, window } = useFolderAsks({ board, arrangement, titleOf });
  const { takeOff, notice } = useTakenOff(arrangement, titleOf);
  const coloured = useTileColours(board);
  const [colourOf, askColour] = useState<{ ref: string; title: string } | null>(null);
  // Unlike arranging, also on a wall, whose tiles have no menu.
  const server = board.mode === 'server';
  const published = server && board.view === 'published';
  const canPlace = server && !published && !ofPage && online;

  const colour = (ref: string, title: string): TileMenuEntry[] =>
    coloured && canPlace ? [{ key: 'colour', label: t('Colour…'), icon: <ColourIcon size={14} />, dialog: true, run: () => askColour({ ref, title }) }] : [];

  const inFolders = (tile: string, key: string | null): TileMenuEntry[] => {
    if (!canPlace) return [];
    if (key !== null) return onFolderPage(arrangement, titleOf, tile, key);
    if (folderOf(layout, tile)) return [];
    return [{ key: 'into-folder', rare: true, label: t('Put into folder…'), icon: <FolderIcon size={14} />, dialog: true, run: () => ask({ what: 'put', tile }) }];
  };

  // Without a tile there is nothing to move; the page's own arrangement is still there.
  const arrange: TileMenuEntry[] =
    can && !arranging && (layout.length > 0 || pages)
      ? [
          {
            key: 'arrange',
            label: t('Arrange'),
            icon: <ArrangeIcon size={14} />,
            rare: true,
            disabled: !online,
            title: !online ? t('Your AI is offline. You can arrange the board when it’s back') : inColumn ? t('Move tiles up and down') : t('Move and resize tiles'),
            run: arrangement.start,
          },
        ]
      : [];

  const takeOffEntry = (tile: string): TileMenuEntry[] =>
    can && !ofPage && hasPinnedWidget(layout, tile)
      ? [
          {
            key: 'take-off',
            label: t('Take off the board'),
            icon: <RemoveIcon size={14} />,
            disabled: !online,
            title: online ? t('Nothing gets deleted. You can bring it back with +.') : t('Your AI is offline. You can change your board when it’s back'),
            run: () => takeOff(tile),
          },
        ]
      : [];

  const folderMenu = ({ folder, ...rest }: PinnedFolder, inHead = false): ReactNode => {
    if (!server || wall) return null;
    const name = folderName({ folder, ...rest }, titleOf);
    const opens = (what: 'rename' | 'dissolve' | 'share' | 'knows') => () => ask({ what, folder });
    return (
      <TileMenu
        title={name}
        inHead={inHead}
        // The folder's chat, as the list in the chat's head opens it.
        chatOf={folder}
        onKnows={hasAssistantHere(board, onHub) ? { label: t('What “{title}” knows', { title: name }), open: opens('knows') } : undefined}
        // Its own tiles shared with the same people in one go; the folder itself is not shared.
        onShare={published ? undefined : opens('share')}
        places={[
          ...(canPlace ? [{ key: 'rename-folder', label: t('Rename…'), icon: <PencilIcon size={14} />, dialog: true, run: opens('rename') }] : []),
          ...colour(entryKey({ folder, ...rest }), name),
          ...arrange,
          ...(canPlace ? [{ key: 'dissolve-folder', label: t('Dissolve folder'), icon: <RemoveIcon size={14} />, dialog: true, run: opens('dissolve') }] : []),
        ]}
      />
    );
  };

  const putBack = (tile: string) => {
    const title = titleOf(tile);
    const size = board.widgets[tile]?.manifest.size;
    if (opened) {
      place(addToFolder(layout, opened.folder, tile, size), t('{title} is in the folder “{folder}”.', { title, folder: folderName(opened, titleOf) }));
      cameInto(tile, opened.folder);
    } else place(withTile(layout, tile, size), t('{title} is on the board.', { title }));
    showTile(tile);
  };

  return {
    arrange,
    ofTile: (tile, folder) => [...colour(tile, titleOf(tile)), ...inFolders(tile, folder), ...arrange, ...takeOffEntry(tile)],
    ofOpened: (tile, line) => [...colour(tile, titleOf(tile)), ...(line ? inFolders(tile, line.folder) : []), ...arrange, ...takeOffEntry(tile)],
    folderMenu,
    putBack,
    putInto,
    notice,
    window: colourOf ? <TileColourDialog board={board} of={colourOf.ref} title={colourOf.title} onClose={() => askColour(null)} /> : window,
  };
}
