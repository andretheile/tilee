// The page of the board: its bar, Today, the tiles and the folders, or a folder's page in their place, and the opened tile
// over them.

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { BoardClient, ClientState } from '../client.ts';
import { withCollapsed, withFolderTiles, withoutOwnersTiles } from '../folders.ts';
import { ArrangeBar, withWidget } from '../components/Arrange.tsx';
import { EditNotice, PublishedBanner, SaidOverBoard, ToTop, TopBar } from '../components/Chrome.tsx';
import { FirstSteps, useFirstSteps } from '../components/FirstSteps.tsx';
import { PageFoot } from '../components/Foot.tsx';
import { EyeIcon } from '../components/icons.tsx';
import { BarOrnament } from '../components/Ornament.tsx';
import { ActingBanner } from '../components/PageAccounts.tsx';
import { signinFailureText, useSigninFailure } from '../components/SignIns.tsx';
import { useNarrow, usePath } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import type { LineAway } from '../list.ts';
import { useLook } from '../look.ts';
import { useHeld } from '../parts/held.ts';
import { closeSettings, openSettings } from '../parts/settings-window.ts';
import { toChat } from '../parts/to-chat.ts';
import { canReach } from '../rules/workspace.ts';
import { dayOrder, dueTokens, folderName, isFolder, phoneOrder, type BoardResponse, type ThemeTokens } from '../shared/index.ts';
import { boardSheetOf, closeFolder, folderOfPath, folderPageOf } from '../sheet.ts';
import { boardTitle, MarkNotice, tasks, troubles } from '../tile/index.ts';
import { wall } from '../wall.ts';
import { ArrangedLine } from './ArrangedLine.tsx';
import { saveLayout } from './arrangement.ts';
import { BoardHeading, FolderHeading } from './BoardHeading.tsx';
import type { Drawn } from './drawn.ts';
import { EmptyBoard, EmptyWall, WorkspaceWait } from './EmptyBoard.tsx';
import { Grid } from './Grid.tsx';
import type { DayInGrid } from './grid-places.ts';
import { showView } from './loaded.ts';
import { useNewTiles } from './new-tiles.ts';
import { OpenedTile } from './OpenedTile.tsx';
import { useDueTiles, useOpenInList } from './said-today.ts';
import { useTitleOf } from './titles.ts';
import { useArrangement, type Arrangement } from './use-arrangement.ts';
import { useChatHere } from './use-chat-here.ts';
import { useFolderFocus, useOpenFolder } from './use-open-folder.ts';
import { usePlacing } from './use-placing.tsx';

/** Where Today stands on the board, and what it is told of it there. */
interface TodayAt {
  board: BoardResponse;
  tokens: ThemeTokens;
  titleOf: (tile: string) => string;
  /** The line about whose order the tiles stand in, in a look whose headline is Today's. */
  arranged: ReactNode;
  grid: DayInGrid | null;
  /** The tiles that stand open beside a list. */
  open: ReadonlySet<string> | null;
}

interface BoardProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  state: ClientState;
  /** Draws Today, over the tiles or as the grid's first. */
  today: (at: TodayAt) => ReactNode;
  /** The lines the person put away or finished in Today a moment ago. */
  linesAway: readonly LineAway[];
  /** What sharing gives a tile of the person's own. */
  sharingOf: Drawn['one'];
  /** The settings window lies over the board. */
  covered: boolean;
  /** The windows of other areas over the board. */
  children: ReactNode;
}

/** Over the lines of a list the day has one column of lines, as in a narrow tile. */
const LIST_DAY_COLUMNS = 4;

const openSecrets = () => openSettings('secrets');
/** At a project's card, from a tile's menu ("Settings of the project"). */
const openProjects = (project?: string) => openSettings('projects', project ? { project } : null);

export function Board({ board: whole, tokens, client, state, today, linesAway, sharingOf, covered, children }: BoardProps) {
  // A wall is read by whoever passes: what the assistant knows is not on it.
  const board = useMemo(() => (wall ? withoutOwnersTiles(whole) : whole), [whole]);
  const { now, pinned } = board.board;
  const title = boardTitle(board.board.title);
  const empty = now.length === 0 && pinned.length === 0;
  const server = board.mode === 'server';
  // The person's own board, as they change it, or as others see it.
  const published = server && board.view === 'published';
  const own = server && !published;
  // Pages exist only when the instance has them (PAGES): otherwise nothing here offers them.
  const pages = server && board.pages === true;
  const onHub = state.workspaceMode === 'hub';
  // A change of the board wakes a sleeping workspace, or runs directly on the hub.
  const online = canReach(board.workspace) || onHub;
  const acting = state.actor !== null;

  const path = usePath();
  // The tile opened over the board or a folder, as a sheet, at its own address, and the folder whose page is open.
  const sheet = boardSheetOf(path);
  const folderKey = folderPageOf(path)?.key ?? null;
  const titleOf = useTitleOf(board);
  const look = useLook(tokens);
  // On a narrow screen the entries stand in one column, whose own order is arranged there with buttons.
  const narrow = useNarrow();

  const arrangement = useArrangement({ board, can: own && !wall, pages, narrow, titleOf });
  const { layout, on: arranging, ofPage, stop: stopArranging } = arrangement;
  // A look whose board is a list has the phone's order on every screen, also to arrange it; the person's
  // own page is arranged on its grid.
  const listed = look.list === true && !ofPage;
  const inColumn = narrow || listed;
  const openedFolder = useOpenFolder(folderKey, pinned, layout);
  const folder = ofPage ? null : openedFolder;
  const name = folder && folderName(folder, titleOf);
  useFolderFocus(folder?.folder ?? null);
  const placing = usePlacing({ board, onHub, arrangement, can: own && !wall, online, pages, inColumn, folder, titleOf });

  const showAiOffer = useCallback(() => client.showFirstSteps('ai'), [client]);
  const chat = useChatHere({ board, tokens, onHub, tile: sheet, folder: folderKey, titleOf, onFirstSteps: showAiOffer });
  useEscape(arrangement, folder !== null, chat.open);

  // The First steps card: on the person's own board, not while acting for a page account, arranging
  // or in a folder. Asked for, it closes what covers it.
  const { close: closeChat, show: showChat } = chat;
  const uncover = useCallback(() => {
    closeChat();
    closeSettings();
    if (folderOfPath(window.location.pathname)) closeFolder();
    if (arranging) stopArranging();
  }, [arranging, stopArranging, closeChat]);
  const firstSteps = useFirstSteps({ board, state, client, eligible: !wall && own && !acting && !arranging && !folder, onAsked: uncover });
  // The First steps come first, and lead to the builder at their end. Only for a person who put them
  // away, and until the account's first chat message, the chat opens by itself as the page shows the
  // board; not on a narrow screen, where it covers the tiles.
  const stepsFirst = !firstSteps.putAway;
  useEffect(() => {
    if (wall || !server) return;
    if (client.takeFirstChat(stepsFirst || window.matchMedia('(max-width: 760px)').matches)) showChat();
  }, [client, server, stepsFirst, showChat]);

  // While the workspace is not ready, a board without tiles says so in their place, unless the First steps
  // card says it; a board on the hub has no workspace to wait for, also after a request for one that
  // ended without it.
  const setup = state.onboarding?.workspace;
  const notReady = !wall && server && setup !== undefined && setup.state !== 'ready' && !onHub && !arranging;
  // A workspace that could not be made: the hub's sentence.
  const failure = setup?.message ? { text: setup.message, said: setup.messageSaid } : null;
  // Said in one place: the card, a board without tiles, or the bar. When the card says that the workspace could not be made,
  // there is no board to show or to fill below it.
  const waitShown = notReady && !firstSteps.shown && (failure !== null || empty);
  const failureInCard = notReady && firstSteps.shown && failure !== null;

  // Today's order of the board, sent by the routine that arranges it: on the owner's own board (the
  // hub gives it to no other view), in the phone's column and on the wide grid, never while arranging.
  const todayOrder = board.arranged && own && !arranging ? board.arranged : null;
  const arrangedLine = !wall && todayOrder && <ArrangedLine arranged={todayOrder} />;
  // In a list, what the tiles say in Today, and which of them stand open: the board's, or the open folder's.
  const inOrder = folder ? phoneOrder(folder.subTiles) : todayOrder ? dayOrder(layout, todayOrder.order) : phoneOrder(layout);
  const list = useOpenInList({ on: listed && !arranging, order: inOrder, place: folder?.folder ?? '', board, linesAway });
  const due = useDueTiles(board, linesAway, dueTokens(tokens) !== null && own && !arranging);
  // Today: on the board itself, never while arranging nor in the published view. A look may have it as the first tile of the
  // grid, and may have it head the board, with the line about the order.
  const todayShows = !folder && !arranging && !published && !wall;
  const dayColumns = todayShows && layout.length > 0 ? (look.dayColumns ?? (look.list ? LIST_DAY_COLUMNS : null)) : null;
  const todayPart = (grid: DayInGrid | null) => today({ board, tokens, titleOf, arranged: look.today ? arrangedLine : null, grid, open: list?.tiles ?? null });

  const newOf = useNewTiles({
    layout,
    folder: folder?.folder ?? null,
    active: own && !wall && !arranging && !sheet && !covered,
    focusElsewhere: toChat.waits(),
    shownElsewhere: state.firstStepsAsked !== null,
  });

  const drawn: Drawn = {
    every: { board, client, tasks: useHeld(tasks), onHub, onSecrets: server ? openSecrets : undefined, onProjects: server ? openProjects : undefined },
    one: sharingOf,
    tokens,
    trouble: useHeld(troubles),
    titleOf,
  };
  const grid = {
    drawn,
    arranging,
    newOf,
    inColumn,
    list,
    opened: sheet,
    placesOf: placing.ofTile,
    // Collapsing a tile to its bar, on the board and in a folder: the person's choice, kept with the board where its
    // arrangement can be saved. Null takes the choice away: the tile follows its page again.
    collapse: own && !ofPage && !listed ? { online, onChange: (tile: string, collapsed: boolean | null) => void saveLayout(withCollapsed(layout, tile, collapsed)) } : null,
  };
  const into = (index: number, key: string) => {
    const entry = layout[index];
    if (entry && isFolder(entry)) arrangement.say(t('A folder does not go into a folder.'));
    else if (entry) placing.putInto(entry.widget, key);
  };

  const [signinFailure, dismissSigninFailure] = useSigninFailure();
  const bar = useRef<HTMLElement>(null);
  return (
    <div className="page board-page" data-chat-open={chat.open ? '' : undefined} data-has-dock={server && !wall && !chat.inBar ? '' : undefined} data-wall={wall ? '' : undefined}>
      {/* On a wall (wall.ts) the tiles have the screen: no chat or foot, hardly a notice, and no bar but a folder's name and the way back. */}
      <TopBar
        bar={bar}
        board={board}
        state={state}
        client={client}
        place="board"
        chat={sheet ? null : chat.bar}
        folder={folder !== null}
        ornament={<BarOrnament board={board} tokens={tokens} />}
        heading={folder ? <FolderHeading board={title} name={name ?? ''} menu={placing.folderMenu(folder, true)} /> : <BoardHeading title={title} />}
        more={[
          ...placing.arrange.map(({ run, ...entry }) => ({ ...entry, onSelect: run })),
          ...(own && board.hasUnpublishedChanges ? [{ key: 'published', label: t('See it as others do'), icon: <EyeIcon size={14} />, onSelect: () => showView('published') }] : []),
        ]}
        makingSaid={firstSteps.shown || waitShown}
        putBack={{ folder: name, run: placing.putBack }}
        onFirstSteps={!acting && !published ? () => client.showFirstSteps() : undefined}
      />

      {/* Also on a wall: nobody should use another person's account without seeing it. */}
      {server && <ActingBanner state={state} client={client} />}
      {!wall && (
        <>
          {published && <PublishedBanner onBack={() => showView('draft')} />}
          <SaidOverBoard />
          {/* Adding a sign-in or confirming through another service that failed there, once. */}
          {server && signinFailure && <EditNotice message={() => signinFailureText(signinFailure, state.mailOptions?.registration ?? null)} onDismiss={dismissSigninFailure} />}
          {/* What the user's tiles marked in their name, said outside the tiles. */}
          {server && <MarkNotice />}
        </>
      )}

      {arranging && (
        <ArrangeBar
          board={board}
          layout={folder ? folder.subTiles : layout}
          folderName={name}
          online={online}
          waiting={arrangement.waits}
          announcement={arrangement.said}
          onAdd={(tile) => arrangement.change(withWidget(board, layout, tile), t('{title} is on the page.', { title: titleOf(tile) }))}
          onDone={stopArranging}
          target={arrangement.target}
          onTarget={pages && !narrow ? arrangement.switchTo : undefined}
          narrow={inColumn}
          list={listed}
          // The column stood in today's order: arranging shows the person's own, and a change ends today's.
          dayCovers={!narrow && !folder && !ofPage && look.dayColumns !== undefined}
          dayOrderEnds={inColumn && !folder && !ofPage && own && board.arranged !== undefined}
          pageWidgets={arrangement.pageTiles()}
          onFollowBoard={arrangement.followBoard}
          onCloseGaps={(next, said) => arrangement.change(folder ? withFolderTiles(layout, folder.folder, next) : next, said)}
        />
      )}

      <main data-arranging={arranging ? '' : undefined} data-arranging-page={ofPage ? '' : undefined}>
        {firstSteps.shown && (
          <FirstSteps
            board={board}
            tokens={tokens}
            state={state}
            client={client}
            card={firstSteps}
            covered={covered}
            onWorkspaceSettings={(leave = false) => openSettings('workspace', leave ? 'leave-workspace' : undefined)}
            onBuilder={() => {
              toChat.choose(state.noBuilder ? 'assistant' : 'builder');
              showChat();
            }}
          />
        )}
        {waitShown ? (
          <WorkspaceWait message={failure} />
        ) : failureInCard ? null : folder ? (
          <Grid
            key={`folder:${folder.folder}`}
            {...grid}
            entries={folder.subTiles}
            label={name ?? ''}
            folder={folder.folder}
            removes={false}
            onArrange={(next, said) => arrangement.change(withFolderTiles(layout, folder.folder, next), said)}
          />
        ) : (
          <>
            {todayShows && dayColumns === null && todayPart(null)}
            {!look.today && arrangedLine}
            {(layout.length > 0 || arranging) && (
              <Grid
                {...grid}
                entries={layout}
                label={t('Pinned')}
                folder={null}
                removes={ofPage}
                dayKeys={todayOrder?.order ?? null}
                day={dayColumns === null ? null : { columns: dayColumns, part: todayPart }}
                due={due}
                onArrange={arrangement.change}
                folderMenu={placing.folderMenu}
                onInto={into}
              />
            )}
            {wall && empty && <EmptyWall />}
            {/* On an empty board the First steps card stands in place of the text; once its first step was skipped, the text stays below it, for the way back to that step. */}
            {!wall && empty && !arranging && (!firstSteps.shown || (firstSteps.skipped && firstSteps.focus?.part !== 'tiles')) && (
              <EmptyBoard server={server} noWorkspace={onHub} noBuilder={state.noBuilder} withCard={firstSteps.shown} onConnectAi={showAiOffer} onSuggest={!acting && !published ? () => client.showFirstSteps('tiles') : undefined} />
            )}
          </>
        )}
      </main>
      {!wall && !sheet && !chat.inBar && chat.dock}
      {!wall && <ToTop bar={bar} />}
      {/*
        The board's foot, after the tiles and above the dock (the page's end has room for it). A local
        hub has no settings and none of the operator's texts: its language switch is here, kept in this browser.
      */}
      {!wall && <PageFoot language={!server} options={server ? state.mailOptions : null} />}
      {!wall && placing.notice}
      {/* What a folder's command did, said where arranging does not say it. */}
      {!arranging && (
        <p className="sr-only" aria-live="polite">
          {arrangement.said}
        </p>
      )}
      {placing.window}
      {!wall && !sheet && chat.panel}
      <OpenedTile
        tile={sheet}
        folder={folderKey}
        list={list && inOrder}
        drawn={drawn}
        acting={acting}
        placesOf={(tile) => placing.ofOpened(tile, list ? { folder: folder?.folder ?? null } : null)}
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
