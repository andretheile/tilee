// The page of the board: its bar, Today, the tiles and the folders, or a folder's page in their place, and the opened tile
// over them.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BesideChat, wideQuery } from '../parts/beside-chat.ts';
import type { Connection } from '../parts/Connection.tsx';
import { EyeIcon } from '../parts/icons.tsx';
import { FirstSteps, showFirstSteps, useFirstStepsAsked } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { PageFoot } from '../parts/Foot.tsx';
import { useMedia } from '../parts/hooks.ts';
import type { MenuEntry } from '../parts/MenuPopover.tsx';
import { openSettings } from '../parts/settings-window.ts';
import { useFindShortcut } from '../parts/shortcut.ts';
import type { Read } from '../parts/store.ts';
import { toChat } from '../parts/to-chat.ts';
import type { BoardResponse } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { closeFolder } from '../parts/sheet.ts';
import { boardTitle } from '../tile/index.ts';
import { wall } from '../parts/wall.ts';
import { ArrangeBar } from './ArrangeBar.tsx';
import { BoardHeading, FolderHeading } from './BoardHeading.tsx';
import { useDrawn } from './drawn.ts';
import { DAY_BESIDE } from './grid-places.ts';
import { WorkspaceWait } from './EmptyBoard.tsx';
import type { LineAway } from './list.ts';
import { showView } from './loaded.ts';
import { useNewTiles } from './new-tiles.ts';
import { OpenedTile } from './OpenedTile.tsx';
import { OverBoard } from './OverBoard.tsx';
import { SkipToTiles } from './SkipToTiles.tsx';
import { TileList } from './TileList.tsx';
import { Tiles } from './Tiles.tsx';
import { ToTop } from './ToTop.tsx';
import { TopBar } from './TopBar.tsx';
import type { Arrangement } from './use-arrangement.ts';
import { useChatHere } from './use-chat-here.ts';
import { useDayHere, type DrawToday } from './use-day-here.tsx';
import { useFirstStepsHere, useOpeningChat, useWorkspaceWait } from './use-first-steps-here.ts';
import { useHere, type Here } from './use-here.ts';

interface BoardProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  connection: Read<Connection>;
  today: DrawToday;
  /** The lines the person put away or finished in Today a moment ago. */
  linesAway: readonly LineAway[];
  /** Whether the chat opens by itself now, or would if the page had nothing else to show first (`later`). */
  opensChat: (later: boolean) => boolean;
  /** The settings window lies over the board. */
  covered: boolean;
  /** The windows of other areas over the board. */
  children: ReactNode;
}

const showAiOffer = () => showFirstSteps('ai');

export function Board({ board: whole, tokens, connection, today, linesAway, opensChat, covered, children }: BoardProps) {
  const here = useHere(whole, tokens);
  const { board, server, own, onHub, titleOf, arrangement, placing, folder, folderKey, name, sheet } = here;
  const chat = useChatHere({ board, tokens, onHub, tile: sheet, folder: folderKey, titleOf, onFirstSteps: showAiOffer });
  useEscape(arrangement, folder !== null, chat.open);
  const firstSteps = useFirstStepsHere(here, chat);
  useOpeningChat(server, firstSteps, chat, opensChat);
  const wait = useWorkspaceWait(here, firstSteps);
  const day = useDayHere(here, today, linesAway);
  const newOf = useNewTiles({
    layout: arrangement.layout,
    folder: folder?.folder ?? null,
    active: own && !wall && !arrangement.on && !sheet && !covered,
    focusElsewhere: toChat.waits(),
    shownElsewhere: useFirstStepsAsked(),
  });
  const drawn = useDrawn(here);
  const bar = useRef<HTMLElement>(null);
  const title = boardTitle(board.board.title);
  const beside = useMedia(wideQuery(DAY_BESIDE, chat.open));
  const list = useTileList(here);
  return (
    <div className="page board-page" data-chat-open={chat.open ? '' : undefined} data-beside={beside ? '' : undefined} data-has-dock={server && !wall && !chat.inBar ? '' : undefined} data-wall={wall ? '' : undefined}>
      {!wall && !arrangement.on && (folder ? folder.subTiles : board.board.pinned).length > 0 && <SkipToTiles />}
      {/* On a wall (wall.ts) the tiles have the screen: no chat or foot, hardly a notice, and no bar but a folder's name and the way back. */}
      <TopBar
        bar={bar}
        board={board}
        tokens={tokens}
        connection={connection}
        place="board"
        chat={sheet ? null : chat.bar}
        folder={folder !== null}
        heading={folder ? <FolderHeading board={title} name={name ?? ''} menu={placing.folderMenu(folder, true)} /> : <BoardHeading title={title} find={list.find} />}
        more={inMenu(here)}
        makingSaid={firstSteps.shown || wait.shown}
        putBack={{ folder: name, run: placing.putBack }}
      />
      <OverBoard server={server} published={here.published} />
      {arrangement.on && <ArrangeBar here={here} />}

      <main data-arranging={arrangement.on ? '' : undefined} data-arranging-page={arrangement.ofPage ? '' : undefined}>
        {firstSteps.shown && (
          <FirstSteps
            card={firstSteps}
            covered={covered}
            onWorkspaceSettings={(leave = false) => openSettings('workspace', leave ? 'leave-workspace' : undefined)}
            onBuilder={() => {
              toChat.choose(here.noBuilder ? 'assistant' : 'builder');
              chat.show();
            }}
          />
        )}
        {wait.shown ? <WorkspaceWait message={wait.failure} /> : !wait.inCard && (
          <BesideChat value={chat.open}>
            <Tiles here={here} day={day} drawn={drawn} newOf={newOf} firstSteps={firstSteps} />
          </BesideChat>
        )}
      </main>
      {!wall && !sheet && !chat.inBar && chat.dock}
      {!wall && <ToTop bar={bar} />}
      {/*
        The board's foot, after the tiles and above the dock (the page's end has room for it). A local
        hub has no settings and none of the operator's texts: its language switch is here, kept in this browser.
      */}
      {!wall && <PageFoot language={!server} options={server ? undefined : null} />}
      {!wall && placing.notice}
      {/* What a folder's command did, said where arranging does not say it. */}
      {!arrangement.on && (
        <p className="sr-only" aria-live="polite">
          {arrangement.said}
        </p>
      )}
      {placing.window}
      {list.window}
      {!wall && !sheet && chat.panel}
      <OpenedTile
        tile={sheet}
        folder={folderKey}
        list={day.list && day.inOrder}
        drawn={drawn}
        acting={here.acting}
        placesOf={(tile) => placing.ofOpened(tile, day.list ? { folder: folder?.folder ?? null } : null)}
        chat={
          !wall && (
            <>
              {chat.dock}
              {chat.panel}
            </>
          )
        }
      />
      {children}
    </div>
  );
}

/** The list of all tiles, behind the board's name and "/", also on a folder's page. */
function useTileList({ board, arrangement, titleOf }: Here) {
  const [open, setOpen] = useState(false);
  const there = !wall && board.board.pinned.length > 0;
  const enabled = there && !arrangement.on;
  const run = () => setOpen(true);
  useFindShortcut(enabled, run);
  return { find: there ? { enabled, run } : null, window: open && <TileList board={board} titleOf={titleOf} onClose={() => setOpen(false)} /> };
}

/** What the board adds to the bar's menu: arranging it, and how others see it. */
function inMenu({ board, own, placing }: Here): MenuEntry[] {
  const arrange = placing.arrange.map(({ run, ...entry }) => ({ ...entry, onSelect: run }));
  if (!own || !board.hasUnpublishedChanges) return arrange;
  return [...arrange, { key: 'published', label: t('See it as others do'), icon: <EyeIcon size={14} />, onSelect: () => showView('published') }];
}

/** Escape ends arranging, else closes the folder's page; an open dialog (a tile's sheet), the open chat and the notices take it first. */
function useEscape({ on: arranging, stop }: Arrangement, inFolder: boolean, chatOpen: boolean): void {
  useEffect(() => {
    if (!arranging && !inFolder) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (arranging) stop();
      else if (!chatOpen) closeFolder();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [arranging, inFolder, chatOpen, stop]);
}
