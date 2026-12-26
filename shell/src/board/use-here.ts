// The board as it shows now: whose it is and what the person may do with it, the folder or the tile that is open, and how
// its entries stand.

import { useMemo } from 'react';
import { useAccount } from '../entry/index.ts';
import { useNarrow, usePath } from '../hooks.ts';
import { useLook } from '../look/index.ts';
import { canReach } from '../rules/workspace.ts';
import type { BoardResponse } from '../server/index.ts';
import { folderName, type ThemeTokens } from '../shared/index.ts';
import { boardSheetOf, folderPageOf } from '../sheet.ts';
import { wall } from '../wall.ts';
import { withoutOwnersTiles } from './folders.ts';
import { useTitleOf } from './titles.ts';
import { useArrangement } from './use-arrangement.ts';
import { useFolderFocus, useOpenFolder } from './use-open-folder.ts';
import { usePlacing } from './use-placing.tsx';

export type Here = ReturnType<typeof useHere>;

export function useHere(whole: BoardResponse, tokens: ThemeTokens) {
  // A wall is read by whoever passes: what the assistant knows is not on it.
  const board = useMemo(() => (wall ? withoutOwnersTiles(whole) : whole), [whole]);
  const may = useRights(board);
  const { own, pages, onHub, online } = may;
  const path = usePath();
  const folderKey = folderPageOf(path)?.key ?? null;
  const titleOf = useTitleOf(board);
  const look = useLook(tokens);
  // On a narrow screen the entries stand in one column, whose own order is arranged there with buttons.
  const narrow = useNarrow();

  const can = own && !wall;
  const arrangement = useArrangement({ board, can, pages, narrow, titleOf });
  const { ofPage, layout } = arrangement;
  // A look whose board is a list has the phone's order on every screen, also to arrange it; the person's
  // own page is arranged on its grid.
  const listed = look.list === true && !ofPage;
  const inColumn = narrow || listed;
  const openedFolder = useOpenFolder(folderKey, board.board.pinned, layout);
  const folder = ofPage ? null : openedFolder;
  useFolderFocus(folder?.folder ?? null);
  const placing = usePlacing({ board, onHub, arrangement, can, online, pages, inColumn, folder, titleOf });
  return {
    board,
    tokens,
    ...may,
    titleOf,
    look,
    narrow,
    listed,
    inColumn,
    arrangement,
    placing,
    /** The folder that the address names, and the one whose page is open in place of the board, with its name. */
    folderKey,
    folder,
    name: folder && folderName(folder, titleOf),
    /** The tile opened over the board or a folder, as a sheet, at its own address. */
    sheet: boardSheetOf(path),
  };
}

/** Whose board it is, and what the person may do with it. */
function useRights(board: BoardResponse) {
  const me = useAccount();
  const server = board.mode === 'server';
  const published = server && board.view === 'published';
  const onHub = me?.workspaceMode === 'hub';
  return {
    server,
    /** The person's own board, as others see it, or as they change it. */
    published,
    own: server && !published,
    /** Pages exist only when the instance has them (PAGES): otherwise nothing here offers them. */
    pages: server && board.pages === true,
    onHub,
    /** A change of the board wakes a sleeping workspace, or runs directly on the hub. */
    online: canReach(board.workspace) || onHub,
    acting: Boolean(me?.actor),
    noBuilder: me?.noBuilder === true,
  };
}
