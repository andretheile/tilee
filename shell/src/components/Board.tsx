import { MarkNotice } from './People.tsx';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react';
import {
  boardOrderForPage,
  compactLayout,
  dayOrder,
  dayPlaces,
  dueRank,
  entryKey,
  folderByKey,
  folderName,
  folderOf,
  dueTokens,
  folderTiles,
  folderTokens,
  GRID_COLUMNS,
  lineTokens,
  GRID_GAP,
  GRID_ROW_HEIGHT,
  hasPinnedWidget,
  isFolder,
  parseWidgetRef,
  phoneOrder,
  stackedPlaces,
  STYLE_LOOKS,
  type BoardResponse,
  type GridLength,
  type NowBy,
  type NowEntry,
  type PinnedEntry,
  type PinnedFolder,
  type PinnedTile,
  type ArrangedShown,
  type Said,
  type SharesResponse,
  type ThemeStyle,
  type ThemeTokens,
} from '../shared/index.ts';
import { cameByKey, focusByPage } from '../focus.ts';
import { addToFolder, dissolved, withCollapsed, folderKeyFor, moveIntoFolder, newFolderWith, putBackAt, renamed, takeOutOfFolder, withCover, withFolderTiles, withNames, withoutOwnersTiles, withoutTile } from '../folders.ts';
import { besideDay, movedOnPhone, openPlaces, wholeRows, type Rect } from '../layout.ts';
import { lookFonts } from '../looks/fonts.ts';
import { lastEmpty, useQuiet } from '../collapse.ts';
import { useNewTiles } from '../show-new-tiles.ts';
import { canReach, editWaits, errorSentence, type BoardClient, type ClientState, type TodayHidden, type TriggerState } from '../client.ts';
import { linkTo, navigate, pushedEntry, SETTINGS_ENTRY, useNowUntil, usePath, useSearch, useToday } from '../hooks.ts';
import { boardSheetOf, closeFolder, closeSheet, folderOfPath, folderPageOf, isFullSearch, openFolder, openFromToday, openInstead, setSheetFull, tileAddress, WIDGET_ROUTE } from '../sheet.ts';
import { boardTitle, nameWithout, shownTitle, tileNameOutside } from '../tile-names.ts';
import { lineShows, sameSaid, tilesDueToday, withFinished } from '../today.ts';
import { openEntries, openRows, saidNow } from '../list.ts';
import { useLook } from '../look.ts';
import { noBuilderSentence } from '../i18n/errors.ts';
import { formatDate, t, tx } from '../i18n/index.ts';
import { PageFoot } from './Foot.tsx';
import { BarOrnament, Ornament } from './Ornament.tsx';
import { CalendarLeaf } from './CalendarLeaf.tsx';
import { ArrangeBar, useArrangeGrid, useNarrow, useStagedLayout, withWidget, type ArrangeTarget } from './Arrange.tsx';
import { chatAboutRun, useChatDock } from './Chat.tsx';
import { hasAssistantHere, KnowsDialog } from './Knows.tsx';
import { TodayLineItem, type TodayLine } from './TodayLine.tsx';
import { EditNotice, PublishedBanner, ToTop, TopBar } from './Chrome.tsx';
import { FirstSteps, useFirstSteps } from './FirstSteps.tsx';
import { ActingBanner } from './PageAccounts.tsx';
import { settingsOfPath, settingsPath, type ShownEntry } from '../settings-place.ts';
import { SettingsWindow, type SettingsFocus } from './SettingsWindow.tsx';
import { PasskeyNotice } from './Passkeys.tsx';
import { signinFailureText, useSigninFailure } from './SignIns.tsx';
import { FolderShareDialog, folderAudience, ShareLikeFolderDialog } from './FolderShare.tsx';
import { useSharing } from './ShareDialog.tsx';
import { graphShown } from './NotebookGraph.tsx';
import { LineWords, Tile, TileLine, tileWrong } from './Tile.tsx';
import { FolderNewsLine } from './TileNews.tsx';
import { TileMenu, type TileMenuEntry } from './PushAddress.tsx';
import { TakenOffNotice, type TakenOff } from './TakenOff.tsx';
import { DissolveFolderDialog, PutIntoFolderDialog, RenameFolderDialog } from './FolderDialogs.tsx';
import { TileSheet, useHeldSheet } from './TileSheet.tsx';
import { AlertIcon, ArrangeIcon, BackIcon, BoardMark, CloseIcon, EyeIcon, FolderIcon, FrameIcon, ImageIcon, LeaveIcon, MoveDownIcon, MoveUpIcon, PencilIcon, RemoveIcon, SpinnerIcon } from './icons.tsx';
import { saidText } from '../i18n/said.ts';
import { wall } from '../wall.ts';

interface BoardProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  state: ClientState;
}

const DEFAULT_SIZE = { w: 4, h: 3 };

/** From this width on, a look's day is as wide as its `dayColumns`, and a list has its open tiles beside it; below, the day is as wide as the grid and the open tiles stand before the lines. */
const DAY_BESIDE = '(min-width: 1000px)';

function subscribeBeside(onChange: () => void): () => void {
  const media = window.matchMedia(DAY_BESIDE);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** What a cover of the page's making needs besides its lines: its bar, its padding and the line "Also: …". */
const FOLDER_COVER_ROOM = 66;
/** One line of such a cover: the tile's title above, and the tile itself in its form of one line. */
const FOLDER_LINE = 56;
/** The most lines such a cover shows. */
const FOLDER_LINES_MOST = 4;

/** How many of its tiles a cover of the page's making shows as lines at a height of `h` rows, `gap` pixels between two (looks.ts): four at 3, two at 2. */
function folderLines(h: number, gap: number = GRID_GAP): number {
  const height = h * GRID_ROW_HEIGHT + (h - 1) * gap;
  return Math.max(0, Math.min(FOLDER_LINES_MOST, Math.floor((height - FOLDER_COVER_ROOM) / FOLDER_LINE)));
}

/** Each entry with a key that stays its own when the entry moves. */
function keyed<T extends PinnedEntry>(entries: readonly T[]): { key: string; entry: T; order: number }[] {
  const seen = new Map<string, number>();
  return entries.map((entry, order) => {
    const name = entryKey(entry);
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return { key: `${name}#${n}`, entry, order };
  });
}

/**
 * The order the entries stand in the page's document, which the Tab key follows: `places` (their keys
 * from the first place to the last) as they are when the grid is first drawn. From then on none changes
 * its turn, as moving an iframe in the DOM reloads it: where an entry shows comes from CSS alone (grid
 * placement, or `order`). One that comes later goes in after the one before it by place, which moves no
 * other; the next load of the board takes the places anew.
 */
function useStandingOrder(places: readonly string[]): (key: string) => number {
  const standing = useRef<readonly string[]>([]);
  const here = new Set(places);
  const order = standing.current.filter((key) => here.has(key));
  const known = new Set(order);
  places.forEach((key, i) => {
    if (known.has(key)) return;
    order.splice(i === 0 ? 0 : order.indexOf(places[i - 1]!) + 1, 0, key);
    known.add(key);
  });
  useEffect(() => {
    standing.current = order;
  });
  const turns = new Map(order.map((key, turn) => [key, turn]));
  return (key) => turns.get(key) ?? 0;
}

/** A length on the wide grid (stackedPlaces) in the grid's own measures, as CSS. */
function gridLength({ rows, gaps, bars }: GridLength): string {
  return `calc(${rows} * var(--row) + ${gaps} * var(--grid-gap) + ${bars} * var(--bar-row))`;
}

/**
 * The page's order when it has none of its own: the board's tiles of
 * the user's own widgets that some visitor of the page could see, as such a visitor sees them: moved
 * up, each a tile of five fields, a folder's tiles in a row where the folder stands (the page has no folders).
 */
function defaultPageOrder(pinned: readonly PinnedEntry[], shares: SharesResponse | null): PinnedTile[] {
  const order = boardOrderForPage(pinned).filter((entry) => !parseWidgetRef(entry.widget));
  return compactLayout(order, new Set(order.filter((entry) => reachesPage(shares, entry.widget)).map((entry) => entry.widget)), [], true);
}

/** A widget that some visitor of the page could see: on the page, shared with everyone, or with a list. */
function reachesPage(shares: SharesResponse | null, name: string): boolean {
  const audience = shares?.widgets[name];
  return Boolean(audience && (audience.page || audience.instance || audience.persons?.length || audience.lists.length > 0));
}

/** `?arrange=page` and `?arrange=board`, from links on the page and in the settings; read once, then dropped. */
function takeArrange(): ArrangeTarget | null {
  const params = new URLSearchParams(window.location.search);
  const arrange = params.get('arrange') === 'page' ? 'page' : params.get('arrange') === 'board' ? 'board' : null;
  if (arrange) window.history.replaceState(null, '', window.location.pathname);
  return arrange;
}


export function Board({ board: whole, tokens, client, state }: BoardProps) {
  // A wall is read by whoever passes: what the assistant knows is not on it.
  const board = useMemo(() => (wall ? withoutOwnersTiles(whole) : whole), [whole]);
  // Pages exist only when the instance has them (PAGES): otherwise nothing here offers them.
  const pagesOn = board.mode === 'server' && board.pages === true;
  const [queryArrange] = useState(() => {
    const taken = takeArrange();
    return pagesOn || taken !== 'page' ? taken : null;
  });
  // The settings window is open while the address is `/settings` or one of its entries'.
  const path = usePath();
  const settings = board.mode === 'server' ? settingsOfPath(path) : null;
  /** A part of the settings to show first: the internet levels, from a run that did not start; a project's card, from a tile's menu. */
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocus>(null);
  /** Opens the window at an entry, or at none; in the window, it changes the entry in place. */
  const openSettings = useCallback((entry: ShownEntry | null = null) => {
    const open = settingsOfPath(window.location.pathname) !== null;
    if (open) navigate(settingsPath(entry), { replace: true, state: window.history.state, scroll: false });
    else {
      setSettingsFocus(null);
      navigate(settingsPath(entry), { state: { [SETTINGS_ENTRY]: true }, scroll: false });
    }
  }, []);
  // The browser goes back a moment after it is asked to. A second close before that (one Escape can
  // bring the window's cancel and its close) must not go back again, out of the board.
  const closingSettings = useRef(false);
  const closeSettings = useCallback(() => {
    if (closingSettings.current || settingsOfPath(window.location.pathname) === null) return;
    setSettingsFocus(null);
    if (pushedEntry(SETTINGS_ENTRY)) {
      closingSettings.current = true;
      window.addEventListener('popstate', () => (closingSettings.current = false), { once: true });
      window.history.back();
    } else navigate('/', { replace: true, scroll: false });
  }, []);
  const openAgents = useCallback(() => openSettings('agents'), [openSettings]);
  const showAiOffer = useCallback(() => client.showFirstSteps('ai'), [client]);
  // The tile opened over the board or a folder, as a sheet, at its own address.
  const sheet = boardSheetOf(path);
  const sheetTile = useHeldSheet(sheet, state.waitingTiles);
  // The opened tile as large as the window (`?full`).
  const search = useSearch();
  const sheetFull = isFullSearch(search);
  // The folder whose page is open, by the address.
  const folderAt = folderPageOf(path);
  const closeTile = useCallback(() => closeSheet(folderAt ? `/folder/${folderAt.key}` : '/'), [folderAt?.key]);
  // Which tiles and folders have a chat of their own: the chat opens on an opened tile's, or its folder's.
  const chatsKnown = state.tileChats !== null;
  useEffect(() => {
    if ((sheet || folderAt) && board.mode === 'server' && !chatsKnown) void client.loadTileChats();
  }, [sheet, folderAt, board.mode, chatsKnown, client]);
  // A tile in a folder talks in the folder's chat.
  const chatKey = folderAt ? folderAt.key : sheet ? (folderOf(board.board.pinned, sheet)?.folder ?? sheet) : null;
  // What lies under the chat, where its way back on a phone leads: the opened tile, else the folder.
  const titleAt = (name: string) => shownTitle(board.widgets[name]?.manifest) ?? shownTitle(state.shared?.widgets.find((w) => w.ref === name)?.manifest) ?? nameWithout(board, name);
  const folderUnder = folderAt ? folderByKey(board.board.pinned, folderAt.key) : null;
  const under = sheet ? titleAt(sheet) : folderUnder ? folderName(folderUnder, titleAt) : undefined;
  const chat = useChatDock({
    board,
    state,
    client,
    tokens,
    under,
    onAgents: openAgents,
    onFirstSteps: showAiOffer,
    onInternet: () => {
      openSettings('agent');
      setSettingsFocus('internet');
    },
    // On an opened tile, the chat about it (its folder's for a tile in one), started when there is none
    // yet; the chat says so when it cannot be. Someone else's tile has none, nor has a board without a
    // workspace anyone to ask: there, as on a folder's page without a chat, it is the board's.
    onShow: chatKey
      ? () => {
          const known = client.getState().tileChats?.find((c) => c.widget === chatKey);
          if (known || !sheet || parseWidgetRef(chatKey) || state.workspaceMode === 'hub') return client.setChatTab(known?.conversation ?? 'assistant');
          const inFolder = folderByKey(board.board.pinned, chatKey);
          void client.chatAbout(chatKey, inFolder ? folderName(inFolder, titleAt) : titleAt(chatKey));
          return true;
        }
      : undefined,
  });
  const { show: showChat, close: closeChat } = chat;
  // Text for the builder from the gallery or an offer card: the chat opens
  // on the builder with it in the input.
  const draft = state.chatDraft;
  useEffect(() => {
    if (!wall && draft && board.mode === 'server') showChat();
  }, [draft, board.mode, showChat]);
  // Adding a sign-in or confirming through another service that failed there, once.
  const [signinFailure, dismissSigninFailure] = useSigninFailure();
  const { now, pinned } = board.board;
  const title = boardTitle(board.board.title);
  const empty = now.length === 0 && pinned.length === 0;
  const server = board.mode === 'server';
  const published = server && board.view === 'published';
  // While the workspace is not ready, a board without tiles says so in their place, unless the First steps
  // card says it; a board on the hub has no workspace to wait for, also after a request for one that
  // ended without it.
  const notReady = server && state.onboarding !== null && state.onboarding.workspace.state !== 'ready' && state.workspaceMode !== 'hub';
  // A workspace that could not be made: the hub's sentence.
  const madeFailure = state.onboarding?.workspace.message ? { text: state.onboarding.workspace.message, said: state.onboarding.workspace.messageSaid } : null;
  // No workspace at all: the board is on the hub.
  const noWorkspace = server && state.workspaceMode === 'hub';
  const sharing = useSharing(board, state, client, tokens, pagesOn ? () => openSettings('page') : undefined);
  const openSecrets = useCallback(() => openSettings('secrets'), [openSettings]);
  // At a project's card, from a tile's menu ("Settings of the project").
  const openProjects = useCallback(
    (project?: string) => {
      openSettings('projects');
      setSettingsFocus(project ? { project } : null);
    },
    [openSettings],
  );
  const titleOf = useCallback(
    (name: string) => shownTitle(board.widgets[name]?.manifest) ?? shownTitle(state.shared?.widgets.find((w) => w.ref === name)?.manifest) ?? nameWithout(board, name),
    [board, state.shared],
  );
  const zone = {
    board,
    tokens,
    client,
    triggers: state.triggers,
    trouble: state.tileTrouble,
    tileProps: sharing.tileProps,
    onSecrets: server ? openSecrets : undefined,
    onProjects: server ? openProjects : undefined,
    onHub: state.workspaceMode === 'hub',
    titleOf,
  };

  const look = useLook(tokens);
  // Arrange mode: the owner's draft, server mode. On a narrow screen the column's own order, the
  // phone's, with buttons: up and down.
  const narrow = useNarrow();
  // An edit of the layout wakes a sleeping workspace, or runs directly on the hub.
  const online = canReach(board.workspace) || state.workspaceMode === 'hub';
  const canArrange = server && !published && !wall;
  const [arranging, setArranging] = useState(queryArrange !== null);
  const [target, setTarget] = useState<ArrangeTarget>(queryArrange ?? 'board');
  const [announcement, setAnnouncement] = useState('');
  const pageOrder = board.board.page?.pinned ?? defaultPageOrder(pinned, state.shares);
  const arrangingPage = arranging && target === 'page';
  const staged = useStagedLayout(arrangingPage ? pageOrder : pinned, (next) =>
    target === 'page' ? client.savePageLayout(next.filter((entry): entry is PinnedTile => !isFolder(entry))) : client.saveLayout(next),
  );
  const layout = arranging ? staged.layout : pinned;
  // A look whose board is a list has the phone's order on every screen, also to arrange it; the person's
  // own page is arranged on its grid.
  const listed = look.list === true && !arrangingPage;
  const inColumn = narrow || listed;
  // The folder's page: in place of the board's tiles, whose frames go meanwhile.
  const openedFolder = folderAt && !arrangingPage ? folderByKey(layout, folderAt.key) : null;
  const openedName = openedFolder ? folderName(openedFolder, titleOf) : null;
  // An address of a folder the board does not have (any more) is the board's.
  const folderMissing = folderAt !== null && folderByKey(layout, folderAt.key) === null;
  useEffect(() => {
    if (folderMissing) navigate('/', { replace: true, scroll: false });
  }, [folderMissing]);
  // A tile in a folder opens in its folder: its own address leads there, in place.
  const ownSheet = WIDGET_ROUTE.exec(path)?.[1] ?? null;
  const sheetFolder = ownSheet ? (folderOf(pinned, ownSheet)?.folder ?? null) : null;
  useEffect(() => {
    if (ownSheet && sheetFolder) navigate(tileAddress(ownSheet, sheetFolder), { replace: true, state: window.history.state, scroll: false });
  }, [ownSheet, sheetFolder]);
  // The focus goes to the folder's name when its page opens, and back to its cover when it closes.
  const shownFolder = useRef<string | null>(null);
  useEffect(() => {
    const key = openedFolder?.folder ?? null;
    const was = shownFolder.current;
    shownFolder.current = key;
    if (key === was) return;
    if (key) document.querySelector<HTMLElement>('.board-title')?.focus();
    else if (was) document.querySelector<HTMLElement>(`.cell[data-folder="${was}"] .tile-title-button`)?.focus();
  }, [openedFolder?.folder]);

  // Arranging by hand ends today's order (the arranging routine's) once it changed the board: the
  // person took over. Arrange itself shows and changes the person's own order.
  const arrangedChanged = useRef(false);
  const arrangedToday = useRef(board.arranged);
  arrangedToday.current = board.arranged;
  const stopArranging = useCallback(() => {
    staged.flush();
    setArranging(false);
    if (arrangedChanged.current && arrangedToday.current) void client.dropArranged().catch(() => {});
    arrangedChanged.current = false;
  }, [staged, client]);
  // The First steps card: on the person's own board, not while acting for a page account, arranging
  // or in a folder. Asked for, it closes what covers it.
  const uncoverFirstSteps = useCallback(() => {
    closeChat();
    closeSettings();
    if (folderOfPath(window.location.pathname)) closeFolder();
    if (arranging) stopArranging();
  }, [arranging, stopArranging, closeSettings, closeChat]);
  const firstSteps = useFirstSteps({
    board,
    state,
    client,
    eligible: !wall && server && !published && state.actor === null && !arranging && !openedFolder,
    onAsked: uncoverFirstSteps,
  });
  // The First steps come first, and lead to the builder at their end. Only for a person who put them
  // away, and until the account's first chat message, the chat opens by itself as the page shows the
  // board; not on a narrow screen, where it covers the tiles.
  const stepsFirst = !firstSteps.putAway;
  useEffect(() => {
    if (wall || board.mode !== 'server') return;
    if (client.takeFirstChat(stepsFirst || window.matchMedia('(max-width: 760px)').matches)) showChat();
  }, [client, wall, board.mode, stepsFirst, showChat]);
  // Said in one place: the card, a board without tiles, or the bar.
  const waitShown = !wall && notReady && !arranging && !firstSteps.shown && (madeFailure !== null || empty);
  // The card says that the workspace could not be made: no board to show or to fill below it.
  const failureInCard = !wall && notReady && !arranging && firstSteps.shown && madeFailure !== null;
  const switchTarget = (next: ArrangeTarget) => {
    staged.flush();
    setTarget(next);
    if (next === 'page' && folderOfPath(window.location.pathname)) closeFolder();
  };
  useEffect(() => {
    if (arranging && !canArrange) stopArranging();
  }, [arranging, canArrange, stopArranging]);
  // The page's own arrangement is the wide grid's: on a narrow screen arranging is the board's.
  useEffect(() => {
    if (narrow && target === 'page') switchTarget('board');
    // switchTarget is made anew at each render and does the same each time.
  }, [narrow, target]);
  // Escape ends arranging, else closes the folder's page; an open dialog (a tile's sheet), the open
  // chat and the notices take it first.
  const folderOpen = openedFolder !== null;
  const chatOpen = chat.open;
  useEffect(() => {
    if (!arranging && !folderOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (arranging) stopArranging();
      else if (!chatOpen) closeFolder();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [arranging, folderOpen, chatOpen, stopArranging]);

  const arrange = (next: PinnedEntry[], said: string) => {
    if (!arrangingPage && JSON.stringify(next) !== JSON.stringify(layout)) arrangedChanged.current = true;
    // A folder whose cover tile left keeps the name it had: the check reads no folder without either.
    staged.stage(withNames(layout, next, titleOf));
    setAnnouncement(said);
  };

  // The commands about where a tile stands: in its menu, a folder's own and the bar's "+", wherever the
  // board's arrangement can be saved (the owner's draft, its workspace reachable), on a phone too, where nothing is dragged.
  const canPlace = server && !published && !arrangingPage && online;
  const [folderAsk, setFolderAsk] = useState<{ kind: 'put'; widget: string } | { kind: 'rename' | 'dissolve' | 'share'; key: string } | { kind: 'share-like'; widget: string; key: string } | null>(null);
  /** The folder whose assistant's window is open, from the folder's menu. */
  const [knows, setKnows] = useState<string | null>(null);
  /** A tile of the person's put into a folder whose other tiles are shared alike: asked once whether it is shared so too. */
  const askShareLike = (widget: string, key: string) => {
    const folder = folderByKey(layout, key);
    if (server && folder && folderAudience(folder, widget, board, state.shares)) setFolderAsk({ kind: 'share-like', widget, key });
  };
  /** A command's new arrangement, saved as arranging saves it, and said; nothing when it does not apply. */
  const place = (next: PinnedEntry[] | null, said: string) => {
    if (!next) return;
    if (arranging) return arrange(next, said);
    void client.saveLayout(withNames(layout, next, titleOf));
    setAnnouncement(said);
  };
  // Collapsing a tile to its bar, on the board and in a folder: the person's choice, kept with the
  // board where its arrangement can be saved; greyed while the workspace is offline, as arranging is.
  // A choice that is what the tile is by itself (null) takes the field away: it follows its page again.
  const collapse = server && !published && !arrangingPage ? { online, onChange: (widget: string, collapsed: boolean | null) => void client.saveLayout(withCollapsed(layout, widget, collapsed)) } : null;
  const intoFolder = (widget: string, key: string) => {
    const target = folderByKey(layout, key);
    if (!target) return;
    place(moveIntoFolder(layout, widget, key), t('{title} is in the folder “{folder}”.', { title: titleOf(widget), folder: folderName(target, titleOf) }));
    askShareLike(widget, key);
  };
  const newFolder = (widget: string, name: string) => {
    const taken = new Set([...Object.keys(board.widgets), ...layout.filter(isFolder).map((f) => f.folder)]);
    place(newFolderWith(layout, widget, folderKeyFor(name, taken, widget), name), t('{title} is in the new folder “{folder}”.', { title: titleOf(widget), folder: name }));
  };
  // A tile taken off, with the way back to its place while the notice stands (TakenOff.tsx); one that is
  // on the board again, by Undo or as the change could not be saved, has none.
  const [taken, setTaken] = useState<TakenOff | null>(null);
  const endTaken = useCallback(() => setTaken(null), []);
  const takenNow = taken && !arranging && !hasPinnedWidget(layout, taken.widget) ? taken : null;
  useEffect(() => {
    if (taken && !takenNow) setTaken(null);
  }, [taken, takenNow]);
  const takeOff = (widget: string) => {
    place(withoutTile(layout, widget), '');
    setTaken({ widget, title: titleOf(widget), before: layout });
  };
  const undoTakeOff = () => {
    if (!taken) return;
    setTaken(null);
    place(putBackAt(layout, taken.before, taken.widget), '');
    client.showTile(taken.widget);
  };
  /** Back from the list of the "+", at a free place: of the folder that is open, else of the board. */
  const putBack = (widget: string) => {
    if (openedFolder) {
      place(addToFolder(layout, openedFolder.folder, widget, board.widgets[widget]?.manifest.size ?? DEFAULT_SIZE), t('{title} is in the folder “{folder}”.', { title: titleOf(widget), folder: openedName ?? '' }));
      askShareLike(widget, openedFolder.folder);
    } else place(withWidget(board, layout, widget), t('{title} is on the board.', { title: titleOf(widget) }));
    client.showTile(widget);
  };
  /** What a tile's menu offers about where it stands: into a folder on the board; out of it, and its cover, in its folder. */
  const placesOf = (widget: string, folderKey: string | null): TileMenuEntry[] => {
    if (!canPlace) return [];
    if (folderKey === null) {
      if (folderOf(layout, widget)) return [];
      return [{ key: 'into-folder', rare: true, label: t('Put into folder…'), icon: <FolderIcon size={14} />, dialog: true, run: () => setFolderAsk({ kind: 'put', widget }) }];
    }
    const folder = folderByKey(layout, folderKey);
    if (!folder) return [];
    const name = folderName(folder, titleOf);
    const entries: TileMenuEntry[] = [
      {
        key: 'take-out',
        label: t('Take out of {folder}', { folder: name }),
        icon: <LeaveIcon size={14} />,
        run: () => place(takeOutOfFolder(layout, widget), t('{title} is on the board again.', { title: titleOf(widget) })),
      },
    ];
    if (folder.cover !== widget) {
      entries.push({ key: 'cover', rare: true, label: t('Show on the cover'), icon: <ImageIcon size={14} />, run: () => place(withCover(layout, folder.folder, widget), t('{title} is the cover of “{folder}”.', { title: titleOf(widget), folder: name })) });
    } else if (folder.groupTitle) {
      entries.push({ key: 'page-cover', rare: true, label: t('Let the page make the cover'), icon: <FrameIcon size={14} />, run: () => place(withCover(layout, folder.folder, null), t('The cover of “{folder}” is made of its tiles.', { folder: name })) });
    }
    return entries;
  };

  // Arranging, in the board's own menu, a folder's and every tile's: the page the tile is on, the board
  // or its folder. Without a tile there is nothing to move; the page's own arrangement is still there.
  const arrangeEntry: TileMenuEntry | null =
    canArrange && !arranging && (layout.length > 0 || pagesOn)
      ? {
          key: 'arrange',
          label: t('Arrange'),
          icon: <ArrangeIcon size={14} />,
          rare: true,
          disabled: !online,
          title: !online
            ? t('Your AI is offline, so the board cannot be rearranged now')
            : narrow || look.list
              ? t('Move tiles up and down')
              : t('Move and resize tiles'),
          run: () => setArranging(true),
        }
      : null;
  const arrangeEntries = arrangeEntry ? [arrangeEntry] : [];
  // Today's order of the board, sent by the routine that arranges it: on the owner's own board (the
  // hub gives it to no other view), in the phone's column and on the wide grid, never while arranging.
  const todayOrder = board.arranged && server && !published && !arranging ? board.arranged : null;
  const arrangedLine = !wall && todayOrder ? <ArrangedLine arranged={todayOrder} onOwn={() => void client.dropArranged().catch(() => {})} /> : null;
  /** Where Today stands without a tile's card, its note the board's headline (looks.ts). */
  const headline = look.today;
  // Today: on the board itself, never while arranging nor in the published view.
  const todayShows = !openedFolder && !arranging && !published && !wall;
  const todayPart = (grid: DayInGrid | null) => (
    <TodayPart entries={now} board={board} state={state} client={client} tokens={tokens} arranged={headline ? arrangedLine : null} grid={grid} open={list?.widgets ?? null} />
  );
  // In a look that has it so, it is the first tile of the grid.
  const dayInGrid = todayShows && layout.length > 0 ? (look.dayColumns ?? (look.list ? LIST_DAY_COLUMNS : null)) : null;
  // In a list, what the tiles say in Today, and which of them stand open: the board's, or the open folder's.
  const listOrder = openedFolder ? phoneOrder(openedFolder.subTiles) : todayOrder ? dayOrder(layout, todayOrder.order) : phoneOrder(layout);
  const list = useOpenInList({ on: listed && !arranging, order: listOrder, place: openedFolder?.folder ?? '', board, state });
  /** A press beside the opened tile, on the line of another one: that tile in its place. */
  const openLineAt = (x: number, y: number): boolean => {
    const at = [...document.querySelectorAll<HTMLElement>('.grid[data-list] .tile[data-line][data-widget]')].find((tile) => {
      const { left, right, top, bottom } = tile.getBoundingClientRect();
      return x >= left && x <= right && y >= top && y < bottom;
    });
    const widget = at?.dataset.widget;
    // A folder with a cover tile is no tile of the page itself.
    if (!widget || !listOrder.some((entry) => !isFolder(entry) && entry.widget === widget)) return false;
    if (widget !== sheet) openInstead(widget, openedFolder?.folder ?? null);
    return true;
  };
  const dueTiles = useDueTiles(board, state, dueTokens(tokens) !== null && server && !published && !arranging);
  /** Taking a tile off the board; it is not deleted, and "Undo" or the "+" brings it back. */
  const takeOffEntries = (widget: string): TileMenuEntry[] =>
    canArrange && !arrangingPage && hasPinnedWidget(layout, widget)
      ? [
          {
            key: 'take-off',
            label: t('Take off the board'),
            icon: <RemoveIcon size={14} />,
            disabled: !online,
            title: online ? t('Nothing in it is deleted; + brings it back') : t('Your AI is offline, so your board cannot change now'),
            run: () => takeOff(widget),
          },
        ]
      : [];
  /** A tile's board commands: where it stands, arranging its page, and off the board. */
  const menuOf = (widget: string, folderKey: string | null): TileMenuEntry[] => [...placesOf(widget, folderKey), ...arrangeEntries, ...takeOffEntries(widget)];
  /** A folder's own menu, on its cover and beside its name on its page: its chat, who sees its tiles, its name, and its end. */
  const folderMenu = (folder: PinnedFolder, inHead = false): ReactNode => {
    if (!server || wall) return null;
    const name = folderName(folder, titleOf);
    const ask = (kind: 'rename' | 'dissolve' | 'share') => () => setFolderAsk({ kind, key: folder.folder });
    return (
      <TileMenu
        title={name}
        inHead={inHead}
        // The folder's chat, as the list in the chat's head opens it.
        onChat={chatAboutRun(client, folder.folder, name)}
        onKnows={hasAssistantHere(board, state) ? { label: t('What “{title}” knows', { title: name }), open: () => setKnows(folder.folder) } : undefined}
        // Its own tiles shared with the same people in one go; the folder itself is not shared.
        onShare={published ? undefined : ask('share')}
        places={[
          ...(canPlace ? [{ key: 'rename-folder', label: t('Rename…'), icon: <PencilIcon size={14} />, dialog: true, run: ask('rename') }] : []),
          ...arrangeEntries,
          ...(canPlace ? [{ key: 'dissolve-folder', label: t('Dissolve folder'), icon: <RemoveIcon size={14} />, dialog: true, run: ask('dissolve') }] : []),
        ]}
      />
    );
  };

  const newOf = useNewTiles({ client, state, layout, folder: openedFolder?.folder ?? null, active: server && !published && !wall && !arranging && !sheet && !settings });

  const bar = useRef<HTMLElement>(null);
  const sheetTitleId = useId();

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
        folder={openedFolder !== null}
        ornament={<BarOrnament board={board} tokens={tokens} />}
        heading={
          openedFolder ? (
            // The folder's page: the way back to the board, by its name, and the folder's name.
            <>
              <button type="button" className="folder-back" aria-label={t('Back to {board}', { board: title })} onClick={closeFolder}>
                <BackIcon size={13} />
                <span>{title}</span>
              </button>
              <div className="topbar-title-row">
                <span className="topbar-mark" aria-hidden="true">
                  <FolderIcon size={20} />
                </span>
                <h1 className="board-title" tabIndex={-1}>
                  {openedName}
                </h1>
                {folderMenu(openedFolder, true)}
              </div>
            </>
          ) : (
            <>
              <div className="topbar-title-row">
                <span className="topbar-mark" aria-hidden="true">
                  <BoardMark size={22} />
                </span>
                <h1 className="board-title" tabIndex={-1}>
                  {title}
                </h1>
              </div>
              <Today />
            </>
          )
        }
        more={[
          ...arrangeEntries.map(({ run, ...entry }) => ({ ...entry, onSelect: run })),
          ...(server && !published && board.hasUnpublishedChanges ? [{ key: 'published', label: t('See it as others do'), icon: <EyeIcon size={14} />, onSelect: () => client.setView('published') }] : []),
        ]}
        onSettings={() => openSettings()}
        makingSaid={firstSteps.shown || waitShown}
        putBack={{ folder: openedName, run: putBack }}
        onFirstSteps={state.actor === null && !published ? () => client.showFirstSteps() : undefined}
      />

      {/* Also on a wall: nobody should use another person's account without seeing it. */}
      {server && <ActingBanner state={state} client={client} />}
      {!wall && (
        <>
          {published && <PublishedBanner onBack={() => client.setView('draft')} />}
          {state.editNotice && <EditNotice message={state.editNotice.message} tone={state.editNotice.tone} onDismiss={() => client.dismissEditNotice()} />}
          {server && signinFailure && <EditNotice message={() => signinFailureText(signinFailure, state.mailOptions?.registration ?? null)} onDismiss={dismissSigninFailure} />}
          {/* What the user's tiles marked in their name, said outside the tiles. */}
          {server && <MarkNotice notice={state.markNotice} client={client} settingsHref={settingsPath('people')} />}
        </>
      )}

      {arranging && (
        <ArrangeBar
          board={board}
          layout={openedFolder ? openedFolder.subTiles : layout}
          folderName={openedName}
          online={online}
          waiting={editWaits(state, arrangingPage ? 'page' : 'layout')}
          announcement={announcement}
          onAdd={(name) => arrange(withWidget(board, layout, name), t('{title} is on the page.', { title: titleOf(name) }))}
          onDone={stopArranging}
          target={target}
          onTarget={pagesOn && !narrow ? switchTarget : undefined}
          narrow={inColumn}
          list={listed}
          // The column stood in today's order: arranging shows the person's own, and a change ends today's.
          dayCovers={!narrow && !openedFolder && !arrangingPage && look.dayColumns !== undefined}
          dayOrderEnds={inColumn && !openedFolder && !arrangingPage && server && !published && board.arranged !== undefined}
          pageWidgets={Object.keys(board.widgets).filter((name) => !parseWidgetRef(name) && reachesPage(state.shares, name))}
          onFollowBoard={
            board.board.page
              ? () => {
                  // What waits goes first, so that the page's own arrangement ends last.
                  staged.flush();
                  void client.savePageLayout(null);
                }
              : undefined
          }
          onCloseGaps={(next, said) => arrange(openedFolder ? withFolderTiles(layout, openedFolder.folder, next) : next, said)}
        />
      )}

      <main data-arranging={arranging ? '' : undefined} data-arranging-page={arrangingPage ? '' : undefined}>
        {firstSteps.shown && (
          <FirstSteps
            board={board}
            tokens={tokens}
            state={state}
            client={client}
            card={firstSteps}
            covered={settings !== null}
            onWorkspaceSettings={(leave = false) => {
              openSettings('workspace');
              if (leave) setSettingsFocus('leave-workspace');
            }}
            onBuilder={() => {
              client.setChatTab(state.noBuilder ? 'assistant' : 'builder');
              showChat();
            }}
          />
        )}
        {waitShown ? (
          <WorkspaceWait message={madeFailure} />
        ) : failureInCard ? null : openedFolder ? (
          <PinnedGrid
            key={`folder:${openedFolder.folder}`}
            entries={openedFolder.subTiles}
            {...zone}
            label={openedName ?? ''}
            folder={openedFolder.folder}
            arranging={arranging}
            removes={false}
            newOf={newOf}
            narrow={inColumn}
            list={list}
            opened={sheet}
            dayKeys={null}
            collapse={listed ? null : collapse}
            onArrange={(next, said) => arrange(withFolderTiles(layout, openedFolder.folder, next), said)}
            placesOf={menuOf}
          />
        ) : (
          <>
            {todayShows && dayInGrid === null && todayPart(null)}
            {!headline && arrangedLine}
            {(layout.length > 0 || arranging) && (
              <PinnedGrid
                entries={layout}
                {...zone}
                label={t('Pinned')}
                folder={null}
                arranging={arranging}
                removes={arrangingPage}
                newOf={newOf}
                narrow={inColumn}
                list={list}
                opened={sheet}
                dayKeys={todayOrder?.order ?? null}
                day={dayInGrid === null ? null : { columns: dayInGrid, part: todayPart }}
                due={dueTiles}
                collapse={listed ? null : collapse}
                onArrange={arrange}
                placesOf={menuOf}
                folderMenu={folderMenu}
                onInto={(index, key) => {
                  const entry = layout[index];
                  if (!entry) return;
                  if (isFolder(entry)) setAnnouncement(t('A folder does not go into a folder.'));
                  else intoFolder(entry.widget, key);
                }}
              />
            )}
            {/* On an empty board the First steps card stands in place of the text; once its first step was skipped, the text stays below it, for the way back to that step. */}
            {wall && empty && (
              <div className="empty">
                <p className="empty-title">{t('Nothing here yet.')}</p>
                <p className="empty-text">{t('Leave the wall mode to put tiles on this board: press the screen, then the button in the corner.')}</p>
              </div>
            )}
            {!wall && empty && !arranging && (!firstSteps.shown || (firstSteps.skipped && firstSteps.focus?.part !== 'tiles')) && (
              <EmptyBoard server={server} noWorkspace={noWorkspace} noBuilder={state.noBuilder} withCard={firstSteps.shown} onConnectAi={showAiOffer} onSuggest={state.actor === null && !published ? () => client.showFirstSteps('tiles') : undefined} />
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
      {sharing.dialog}
      {!wall && <TakenOffNotice taken={takenNow} onUndo={undoTakeOff} onEnd={endTaken} />}
      {/* What a folder's command did, said where arranging does not say it. */}
      {!arranging && (
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>
      )}
      {folderAsk?.kind === 'put' && (
        <PutIntoFolderDialog
          title={titleOf(folderAsk.widget)}
          folders={layout.filter(isFolder).map((f) => ({ key: f.folder, name: folderName(f, titleOf) }))}
          onChoose={(key) => {
            setFolderAsk(null);
            intoFolder(folderAsk.widget, key);
          }}
          onNew={(name) => {
            setFolderAsk(null);
            newFolder(folderAsk.widget, name);
          }}
          onClose={() => setFolderAsk(null)}
        />
      )}
      {folderAsk?.kind === 'rename' && folderByKey(layout, folderAsk.key) && (
        <RenameFolderDialog
          name={folderName(folderByKey(layout, folderAsk.key)!, titleOf)}
          hasCover={folderByKey(layout, folderAsk.key)!.cover !== undefined}
          onSave={(name) => {
            setFolderAsk(null);
            place(renamed(layout, folderAsk.key, name), name ? t('The folder is called “{folder}” now.', { folder: name }) : t('The folder has its cover tile’s name now.'));
          }}
          onClose={() => setFolderAsk(null)}
        />
      )}
      {folderAsk?.kind === 'dissolve' && folderByKey(layout, folderAsk.key) && (
        <DissolveFolderDialog
          name={folderName(folderByKey(layout, folderAsk.key)!, titleOf)}
          hasChat={(state.tileChats ?? []).some((c) => c.widget === folderAsk.key)}
          onDissolve={() => {
            const name = folderName(folderByKey(layout, folderAsk.key)!, titleOf);
            setFolderAsk(null);
            place(dissolved(layout, folderAsk.key), t('The folder “{folder}” is dissolved; its tiles are on the board.', { folder: name }));
          }}
          onClose={() => setFolderAsk(null)}
        />
      )}
      {folderAsk?.kind === 'share' && folderByKey(layout, folderAsk.key) && (
        <FolderShareDialog folder={folderByKey(layout, folderAsk.key)!} name={folderName(folderByKey(layout, folderAsk.key)!, titleOf)} board={board} state={state} client={client} onClose={() => setFolderAsk(null)} />
      )}
      {knows !== null && <KnowsDialog set={knows} client={client} onClose={() => setKnows(null)} />}
      {folderAsk?.kind === 'share-like' && folderByKey(layout, folderAsk.key) && (
        <ShareLikeFolderDialog
          widget={folderAsk.widget}
          title={titleOf(folderAsk.widget)}
          folder={folderName(folderByKey(layout, folderAsk.key)!, titleOf)}
          audience={folderAudience(folderByKey(layout, folderAsk.key)!, folderAsk.widget, board, state.shares) ?? { lists: [], instance: false }}
          client={client}
          onClose={() => setFolderAsk(null)}
        />
      )}
      {!wall && !sheet && chat.panel}
      {sheetTile && (
        // The opened tile, over the board, which stays as it is behind it. The chat goes with the sheet:
        // outside it the page cannot be used while it is open. Its key is the page's own among its
        // siblings: the share window beside it is keyed by the same tile's name, and two equal keys make
        // React mount the window again at every render while the old ones stay in the page.
        <TileSheet
          key={`sheet:${sheetTile}`}
          name={sheetTile}
          open={sheet !== null}
          labelledBy={sheetTitleId}
          full={sheetFull}
          wide={board.widgets[sheetTile]?.manifest.kind === 'memory' || graphShown(search, board, state, sheetTile)}
          onLeaveFull={() => setSheetFull(false)}
          onBeside={list ? openLineAt : undefined}
          onClose={closeTile}
        >
          <Tile
            name={sheetTile}
            full={{ on: sheetFull, toggle: () => setSheetFull(!sheetFull) }}
            board={board}
            tokens={tokens}
            client={client}
            triggers={state.triggers}
            zone="full"
            {...sharing.tileProps(sheetTile)}
            onSecrets={zone.onSecrets}
            onProjects={zone.onProjects}
            onHub={zone.onHub}
            onClose={closeTile}
            titleId={sheetTitleId}
            // Arranging from an opened tile arranges the page behind it, and taking it off leaves nothing
            // to show: the tile closed first.
            // A line of a list has no menu of its own on a touch screen: here is all of it.
            places={[...(list ? placesOf(sheetTile, openedFolder?.folder ?? null) : []), ...arrangeEntries, ...takeOffEntries(sheetTile)].map((entry) => ({ ...entry, run: () => (closeTile(), entry.run()) }))}
          />
          {!wall && sheet && chat.dock}
          {!wall && sheet && chat.panel}
        </TileSheet>
      )}
      {settings && (
        <SettingsWindow
          state={state}
          client={client}
          user={board.user ?? ''}
          asked={settings.entry}
          focus={settingsFocus}
          onChoose={openSettings}
          onClose={closeSettings}
          onFirstSteps={showAiOffer}
        />
      )}
      {/* After a sign-in with the password, the passkeys that no longer sign in here. */}
      {!wall && server && state.passkeyNotice && !settings && (
        <PasskeyNotice
          passkeys={state.passkeyNotice}
          address={state.passkeys?.address ?? ''}
          onClose={() => client.closePasskeyNotice()}
          onSettings={() => {
            client.closePasskeyNotice();
            openSettings('passkeys');
          }}
        />
      )}
    </div>
  );
}

const dayText = (day: Date) => formatDate(day, { weekday: 'long', day: 'numeric', month: 'long' });

function Today() {
  return <p className="board-date">{dayText(useToday())}</p>;
}

interface ZoneProps<T> {
  entries: readonly T[];
  /** A tile's title, or the name it has on the board. */
  titleOf: (name: string) => string;
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  triggers: readonly TriggerState[];
  /** What went wrong in the frames of the person's tiles, for the marks of folders' covers. */
  trouble: ClientState['tileTrouble'];
  /** Server mode: the share action and badge for the user's own tiles. */
  tileProps: ReturnType<typeof useSharing>['tileProps'];
  /** Server mode: opens the settings at Secrets. */
  onSecrets?: () => void;
  /** Server mode: opens the settings at Projects. */
  onProjects?: (project?: string) => void;
  /** The board lives on the hub. */
  onHub?: boolean;
}

/** Who put an entry into Today, when it was not the user. */
function byLabel(by: Exclude<NowBy, 'user'>): string {
  switch (by) {
    case 'assistant':
      return t('by the assistant');
    case 'builder':
      return t('by the builder');
    case 'routine':
      return t('by a routine');
    case 'script':
      return t('by a script');
  }
}

/** Today's columns of lines on a desk by the window's width; a phone (useNarrow) has one. */
const TODAY_FOUR = '(min-width: 1100px)';
const TODAY_THREE = '(min-width: 840px)';
/** How many lines Today shows at rest on a phone, one under the other. */
const TODAY_PHONE_LINES = 3;
/** A note of up to this many characters is short enough for a headline in a look that has it as one. */
const HEADLINE_MAX = 80;
/** Within this long after midnight an open page asks for Today anew. */
const TODAY_ANEW_MS = 60_000;

function subscribeMedia(onChange: () => void): () => void {
  const lists = [TODAY_FOUR, TODAY_THREE].map((query) => window.matchMedia(query));
  for (const list of lists) list.addEventListener('change', onChange);
  return () => {
    for (const list of lists) list.removeEventListener('change', onChange);
  };
}

/**
 * How many lines Today shows at rest: one row of columns on a desk, three on a phone; two rows of two
 * where it is a tile of some of the grid's `columns` (null: as wide as the board) or stands beside a
 * calendar's leaf; one under the other in a tile of four columns or fewer.
 */
function useTodayRoom(columns: number | null, calendar: boolean): { columns: number; lines: number } {
  const narrow = useNarrow();
  const wide = useSyncExternalStore(subscribeMedia, () => (window.matchMedia(TODAY_FOUR).matches ? 4 : window.matchMedia(TODAY_THREE).matches ? 3 : 2));
  if (narrow) return { columns: 1, lines: TODAY_PHONE_LINES };
  const part = columns ?? GRID_COLUMNS;
  if (part < GRID_COLUMNS || calendar) return { columns: part > 4 ? 2 : 1, lines: 4 };
  return { columns: wide, lines: wide };
}

/** Over the lines of a list the day has one column of lines, as in a narrow tile. */
const LIST_DAY_COLUMNS = 4;

/** Today as a tile of the grid (looks.ts, `dayColumns`): where it stands, and whom it tells how many rows it needs. */
interface DayInGrid {
  columns: number;
  style: CSSProperties;
  onRows: (rows: number) => void;
}

/** The fewest rows the day has as a tile, also with nothing to say. */
const DAY_ROWS_LEAST = 2;

/**
 * Tells `onRows` how many rows of the grid the words in `part` need: when the board is drawn first and
 * the look's font is there, when the grid gets another width, when the person shows all lines or fewer,
 * and when the page goes out of sight or comes back. Not when the words change by themselves: no tile
 * moves while someone looks at the board, and what no longer fits scrolls until then.
 */
function useRowsNeeded(part: RefObject<HTMLElement | null>, style: ThemeStyle, all: boolean, onRows: ((rows: number) => void) | undefined): void {
  useLayoutEffect(() => {
    const el = part.current;
    const grid = el?.parentElement;
    if (!el || !grid || !onRows) return;
    let width = 0;
    const measure = () => {
      const { gridAutoRows, rowGap } = getComputedStyle(grid);
      const row = parseFloat(gridAutoRows) || GRID_ROW_HEIGHT;
      const gap = parseFloat(rowGap) || 0;
      width = grid.clientWidth;
      const { height, alignSelf } = el.style;
      Object.assign(el.style, { height: 'auto', alignSelf: 'start' });
      const needed = el.offsetHeight;
      Object.assign(el.style, { height, alignSelf });
      onRows(Math.max(DAY_ROWS_LEAST, Math.ceil((needed + gap) / (row + gap))));
    };
    measure();
    let there = true;
    void lookFonts(style).then(() => there && measure());
    const watch = new ResizeObserver(() => grid.clientWidth !== width && measure());
    watch.observe(grid);
    document.addEventListener('visibilitychange', measure);
    return () => {
      there = false;
      watch.disconnect();
      document.removeEventListener('visibilitychange', measure);
    };
  }, [part, style, all, onRows]);
}

/** How many tiles a look may colour for what is due today (looks.ts, `mosaic`). */
const DUE_TILES_MOST = 2;

/** The person's own tiles on the board that say something due today; none while `on` is false. */
function useDueTiles(board: BoardResponse, state: ClientState, on: boolean): ReadonlySet<string> {
  const lines = on ? board.nowLines : NO_LINES;
  const now = useNowUntil(lines.flatMap((line) => [line.until, line.from, line.later].map((at) => (at ? Date.parse(at) : NaN))).filter(Number.isFinite));
  const today = useToday().toLocaleDateString('en-CA');
  const hidden = state.todayHidden;
  const shown = lines.filter((line) => !((hidden?.kind === 'line' || hidden?.kind === 'later') && sameSaid(hidden, line)));
  const own = new Set(board.board.pinned.flatMap((entry) => (isFolder(entry) || parseWidgetRef(entry.widget) ? [] : [entry.widget])));
  return tilesDueToday(shown, state.todayDone, own, now, today, DUE_TILES_MOST);
}
const NO_LINES: BoardResponse['nowLines'] = [];

/** A board that is a list (looks.ts, `list`): its open entries by their keys, the tiles that are open so, and what each tile says now. */
interface ListShown {
  open: readonly string[];
  widgets: ReadonlySet<string>;
  words: ReadonlyMap<string, { text: string }>;
}

/**
 * Which entries of a list stand open, by what Today says: chosen when the list is first shown, at
 * midnight, and when the page goes out of sight or comes back; never while someone looks at it. Null
 * while `on` is false. `place`: the folder whose page is open, or empty.
 */
function useOpenInList({ on, order, place, board, state }: { on: boolean; order: readonly PinnedEntry[]; place: string; board: BoardResponse; state: ClientState }): ListShown | null {
  const today = useToday().toLocaleDateString('en-CA');
  const now = useNowUntil(on ? board.nowLines.flatMap((line) => [line.until, line.from, line.later].map((at) => (at ? Date.parse(at) : NaN))).filter(Number.isFinite) : []);
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (!on) return;
    const again = () => setSeen((n) => n + 1);
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [on]);
  const words = useMemo(() => saidNow(on ? board.nowLines : NO_LINES, state.todayDone, on ? board.board.now : [], now, today), [on, board, state.todayDone, now, today]);
  const at = on ? `${place}:${today}:${seen}` : null;
  const choose = () => ({ at, open: at === null ? [] : openEntries(order, words, (entry) => !isFolder(entry) && (entry.collapsed ?? lastEmpty(board.user ?? '', entry.widget))) });
  const [chosen, setChosen] = useState(choose);
  if (chosen.at !== at) setChosen(choose());
  const { open } = chosen;
  if (at === null) return null;
  const widgets = new Set(order.filter((entry) => open.includes(entryKey(entry))).flatMap((entry) => (isFolder(entry) ? entry.subTiles.map((tile) => tile.widget) : [entry.widget])));
  return { open, widgets, words };
}

/**
 * The assistant's note at the top of Today: one line of its own that belongs to no tile, across the
 * row, named as the assistant's; plain text, nothing to open. Hidden, it is gone (the hub's DELETE).
 */
function TodayNote({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <li className="today-line today-note" data-now-note="" data-long={text.length > HEADLINE_MAX ? '' : undefined}>
      <div className="today-line-open">
        <span className="today-line-name">
          <span className="today-line-title">{t('From the assistant')}</span>
        </span>
        <span className="today-line-text">{text}</span>
      </div>
      <span className="today-line-away">
        <button type="button" className="today-line-dismiss" aria-label={t("Hide the assistant's note")} title={t('Hide')} onClick={onDismiss}>
          <CloseIcon size={12} />
        </button>
      </span>
    </li>
  );
}

/**
 * Today: the board's first row, a part that looks like a tile and is no tile (not in `pinned`, no
 * menu, nothing to move). It holds the entries placed in Now first, then the lines the tiles on the
 * board say (`board.setNow`; someone else's tile named with its owner) whose window is open, the
 * soonest to end first; what a line says is overdue, and then what it says is due today (`due`), comes
 * before both. At rest one row of them, at most one per tile; "Show all ({n})" shows every
 * line of every tile in place, "Show less" goes back. With nothing to say it is a low bar, and on a board without a
 * tile it is not there. A line is
 * the tile's name small over its text, plain text, never markup or a link; a press opens the tile
 * where it is, over its folder for a tile in one; what else can be done with a line stands on it
 * (TodayLineItem): the tick of a line its tile says how to finish, "Tomorrow" and "Hide". A line
 * whose matter is done already, whoever did it, is not shown. Above them all, the assistant's note when
 * it wrote one (TodayNote), outside the count of one row. A line hidden or finished can be brought
 * back for some seconds ("Undo", client.hideInToday, client.finishInToday).
 *
 * `headline` (the look's `today`, looks.ts): it has no tile's card; the note is the board's headline,
 * and `arranged`, the line about whose order the tiles stand in, shares its foot with "Show all". Its
 * title is in sight only as `titled`; else the date is the headline where there is no note, or a
 * calendar's leaf says it over the lines (`calendar`).
 *
 * `grid` (the look's `dayColumns`): it is the grid's first tile and says how many rows its words need.
 */
function TodayPart({
  entries,
  board,
  state,
  client,
  tokens,
  arranged,
  grid,
  open: openTiles,
}: {
  entries: readonly NowEntry[];
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  tokens: ThemeTokens;
  arranged: ReactNode;
  grid: DayInGrid | null;
  /** The tiles that stand open beside a list: at rest only what is due and no open tile shows. */
  open: ReadonlySet<string> | null;
}) {
  const { today: headline, calendar = false } = useLook(tokens);
  const [all, setAll] = useState(false);
  const room = useTodayRoom(grid?.columns ?? null, calendar);
  const heading = useId();
  // The line hidden last is out already, though the hub does not know it while "Undo" stands.
  const hidden = state.todayHidden;
  const { todayDone } = state;
  const said = withFinished(board.nowLines, todayDone)
    .map((line) => ({ line, finished: todayDone.find((one) => one.line === line) ?? null }))
    .filter(
      ({ line, finished }) =>
        Object.hasOwn(board.widgets, line.widget) &&
        !((hidden?.kind === 'line' || hidden?.kind === 'later') && sameSaid(hidden, line)) &&
        (finished !== null || (!line.dismissed && line.tick !== 'made')),
    );
  const deadlines = [
    board.nowNote ? Date.parse(board.nowNote.until) : NaN,
    ...entries.map((e) => (e.until ? Date.parse(e.until) : NaN)),
    ...said.flatMap(({ line }) => [line.until, line.from, line.later, line.tomorrow].map((at) => (at ? Date.parse(at) : NaN))),
  ].filter(Number.isFinite);
  const now = useNowUntil(deadlines);
  // A midnight passed: until when "Tomorrow" would put a line off is the hub's to say anew, once, and not of every open page at the same moment.
  const passed = said.reduce((last, { line }) => (line.tomorrow && line.tomorrow > last && Date.parse(line.tomorrow) <= now ? line.tomorrow : last), '');
  useEffect(() => {
    if (!passed) return;
    const timer = window.setTimeout(() => void client.refreshBoard(), Math.random() * TODAY_ANEW_MS);
    return () => window.clearTimeout(timer);
  }, [passed, client]);
  // What is overdue and what is due today, by the day of the person looking.
  const day = useToday();
  const today = day.toLocaleDateString('en-CA');
  const placed: TodayLine[] = entries
    .filter((e) => (!e.until || !(Date.parse(e.until) <= now)) && !(hidden?.kind === 'placed' && hidden.widget === e.widget))
    .map((e, i) => ({ key: `placed:${e.widget}:${i}`, widget: e.widget, text: e.reason ?? '', by: e.by && e.by !== 'user' ? byLabel(e.by) : null, said: null, finished: null, undo: false, tomorrow: null, rank: 2 }));
  const open = said
    .filter(({ line, finished }) => finished !== null || lineShows(line, now))
    .map((one) => ({ ...one, rank: dueRank(one.line.due, today) }))
    // The longest overdue first; else the soonest to end.
    .sort((a, b) => a.rank - b.rank || (a.rank === 0 ? a.line.due!.localeCompare(b.line.due!) : 0) || Date.parse(a.line.until) - Date.parse(b.line.until))
    .map(
      ({ line, finished, rank }): TodayLine => ({
        key: `said:${line.widget}:${line.text}`,
        widget: line.widget,
        text: line.text,
        by: null,
        said: line,
        finished: finished?.state ?? null,
        undo: finished?.state === 'done' && finished.undo !== null,
        tomorrow: line.tomorrow && Date.parse(line.tomorrow) > now ? line.tomorrow : null,
        rank,
      }),
    );
  const note = board.nowNote && Date.parse(board.nowNote.until) > now && !(hidden?.kind === 'note' && hidden.at === board.nowNote.at) ? board.nowNote : null;
  // Overdue, then due today, then the placed entries and the tiles' other lines.
  const inOrder = (lines: readonly TodayLine[]) => [...lines.filter((line) => line.rank < 2), ...placed, ...lines.filter((line) => line.rank === 2)];
  const every = inOrder(open);
  // At rest, one line per tile of what the tiles say, as many as one row holds.
  const first = open.filter((line, i) => open.findIndex((other) => other.widget === line.widget) === i);
  // Beside a list only what is due and no open tile shows already.
  const atRest = openTiles ? first.filter((line) => line.rank < 2 && !openTiles.has(line.widget)).slice(0, room.lines) : inOrder(first).slice(0, room.lines);
  const more = every.length > atRest.length;
  const shown = all && more ? every : atRest;

  const nameOf = (widget: string) => {
    const info = board.widgets[widget];
    // Someone else's tile is named with whose it is: "Birthdays · shared by Alex".
    const owner = info?.shared?.owner;
    if (info && owner) return tileNameOutside(board, widget, t('{title}, shared by {name}', { title: shownTitle(info.manifest), name: owner.name }));
    return tileNameOutside(board, widget, shownTitle(info?.manifest) ?? shownTitle(state.shared?.widgets.find((w) => w.ref === widget)?.manifest) ?? nameWithout(board, widget));
  };

  // Brought back, the line has the focus again: the press that hid it was on it.
  const part = useRef<HTMLElement>(null);
  useRowsNeeded(part, tokens.style, all, grid?.onRows);
  const [back, setBack] = useState<TodayHidden | null>(null);
  const undo = () => {
    setBack(hidden);
    client.undoToday();
  };
  useEffect(() => {
    if (!back || hidden) return;
    setBack(null);
    const line =
      back.kind === 'note' ? '[data-now-note]' : `[${back.kind === 'placed' ? 'data-now-line' : 'data-now-said'}="${CSS.escape(back.widget)}"]`;
    const control = part.current?.querySelector<HTMLElement>(`${line} button`) ?? part.current?.querySelector<HTMLElement>('.today-more');
    if (control) focusByPage(control, { preventScroll: true });
  }, [back, hidden]);

  const nothing = every.length === 0 && !note;
  // A board without a tile has no day to show yet: Today comes with the first one. What was just hidden can still be brought back.
  if (nothing && board.board.pinned.length === 0 && !hidden && state.todayError === null) return null;
  const showAll = more && (
    <button type="button" className="link-button today-more" aria-expanded={all} onClick={() => setAll((was) => !was)}>
      {all ? t('Show less') : t('Show all ({n})', { n: every.length })}
    </button>
  );
  return (
    <section
      ref={part}
      className={headline ? 'today today-open' : 'tile today'}
      aria-labelledby={heading}
      data-empty={nothing ? '' : undefined}
      // Lines are left out: "Show all" shows them, and with them what puts a line away where there is no pointer.
      data-rest={more && !all ? '' : undefined}
      data-in-grid={grid ? '' : undefined}
      data-columns={room.columns}
      style={grid?.style}
      // At the keyboard "Undo" is some steps of Tab away: it waits while the focus is in Today.
      onFocus={() => cameByKey() && client.holdToday(true)}
      onBlur={() => client.holdToday(false)}
    >
      {headline ? (
        <>
          <h2 id={heading} className={headline === 'titled' ? 'today-name' : 'sr-only'}>
            {t('Today')}
          </h2>
          {calendar && <CalendarLeaf day={day} />}
          {!note && headline === 'headline' && !calendar && <p className="today-headline">{dayText(day)}</p>}
          {nothing && <p className="today-quiet">{t('Nothing for today')}</p>}
        </>
      ) : (
        <div className="tile-bar today-bar">
          <h2 id={heading} className="tile-title today-title">
            {t('Today')}
          </h2>
          {nothing && <span className="today-quiet">{t('Nothing for today')}</span>}
        </div>
      )}
      {(shown.length > 0 || note) && (
        <ul className="today-lines" style={{ '--today-columns': room.columns } as CSSProperties}>
          {note && <TodayNote text={note.text} onDismiss={() => client.hideInToday({ kind: 'note', at: note.at })} />}
          {shown.map((line) => (
            <TodayLineItem key={line.key} line={line} name={nameOf(line.widget)} client={client} onOpen={() => openFromToday(board.board.pinned, line.widget)} />
          ))}
        </ul>
      )}
      {/* Always there, so that a screen reader hears what comes into it. */}
      <p className="today-undo" role="status" data-shown={hidden || state.todayError ? '' : undefined}>
        {!hidden && state.todayError !== null && <span>{errorSentence(state.todayError)}</span>}
        {hidden && (
          <>
            <span>{hidden.kind === 'later' ? t('Back tomorrow. Nothing changes in the tile.') : t('Hidden from Today.')}</span>
            <button
              type="button"
              className="link-button"
              onClick={undo}
              onPointerEnter={() => client.holdToday(true)}
              onPointerLeave={() => client.holdToday(false)}
            >
              {t('Undo')}
            </button>
          </>
        )}
      </p>
      {headline
        ? (showAll || arranged) && (
            <div className="today-foot">
              {showAll}
              {arranged}
            </div>
          )
        : showAll}
    </section>
  );
}

interface PinnedProps extends ZoneProps<PinnedEntry> {
  /** What the grid is, for a screen reader: the board's tiles, or the folder's name. */
  label: string;
  /** The folder whose page this grid is; null on the board. */
  folder: string | null;
  arranging: boolean;
  /** Arranging takes tiles off here too: on the page, whose tiles have no menu that does. */
  removes: boolean;
  /** Which of an entry's tiles are new on the board: their cell is marked. */
  newOf: (entry: PinnedEntry) => string | undefined;
  /** A narrow screen: the entries stand in one column, in the phone's order, and arranging is that order's. */
  narrow: boolean;
  /** The board is a list (looks.ts, `list`): which entries stand open, the others being one line each; null for a grid, and while arranging. */
  list?: ListShown | null;
  /** The tile whose sheet is open: its line in a list is marked. */
  opened?: string | null;
  /** Today's order of the board's entries: the column's (dayOrder) and the wide grid's places (dayPlaces); null for the person's own. */
  dayKeys: readonly string[] | null;
  /** Today as the grid's first tile, this many columns wide, in a look that has it so; null elsewhere. */
  day?: { columns: number; part: (at: DayInGrid) => ReactNode } | null;
  /** The tiles a look colours for what is due today. */
  due?: ReadonlySet<string>;
  onArrange: (layout: PinnedEntry[], said: string) => void;
  /** A tile's commands about where it stands, by its widget and the folder whose page it is on. */
  placesOf: (widget: string, folder: string | null) => TileMenuEntry[];
  /** A folder's own menu, for its cover; a folder's page has no folders. */
  folderMenu?: (folder: PinnedFolder) => ReactNode;
  /** Arranging the board: the entry at `index` was let go over folder `key`'s cover. */
  onInto?: (index: number, key: string) => void;
  /** Where tiles collapse to their bar (the person's own board, not its published view): the control greyed offline, and the person's choice. */
  collapse: { online: boolean; onChange: (widget: string, collapsed: boolean | null) => void } | null;
}

const NO_TILES: ReadonlySet<string> = new Set();

/** The board's tiles and folders at their places, or a folder's tiles on its page. */
function PinnedGrid({ entries, board, tokens, client, triggers, trouble, tileProps, onSecrets, onProjects, onHub, titleOf, label, folder, arranging, removes, newOf, narrow, list = null, opened = null, dayKeys, day = null, due = NO_TILES, onArrange, placesOf, folderMenu, onInto, collapse }: PinnedProps) {
  const nameOf = (entry: PinnedEntry) => (isFolder(entry) ? folderName(entry, titleOf) : titleOf(entry.widget));
  // The same grid and cells in arrange mode, so that no widget frame reloads. On a narrow screen
  // nothing is dragged on the grid: the column is ordered with buttons (PhoneMoves).
  const arrange = useArrangeGrid({ enabled: arranging && !narrow, removes, layout: entries, titleOf: nameOf, onChange: onArrange, onInto });
  const shown = arrange.shown;
  // On narrow screens the entries stand in one column, in the phone's order, or today's while there is one.
  const column = dayKeys && !arranging ? dayOrder(shown, dayKeys) : phoneOrder(shown);
  // A tile collapsed to its bar: the person's choice, else while its page says it is empty; never while
  // arranging, where every tile shows its full size on the wide grid and every entry is its bar in the
  // phone's column (styles.css), and never a folder on the board (its cover is one).
  const quiet = useQuiet();
  const collapsing = collapse !== null && !arranging;
  const isCollapsed = (entry: PinnedEntry) => collapsing && !isFolder(entry) && (entry.collapsed ?? quiet(entry.widget));
  const { mosaic } = useLook(tokens);
  // The day's rectangle at the top left, where the look has it in the grid.
  const beside = useSyncExternalStore(subscribeBeside, () => window.matchMedia(DAY_BESIDE).matches);
  const [dayRows, setDayRows] = useState(DAY_ROWS_LEAST);
  const dayRect: Rect | null = day && !narrow ? { x: 0, y: 0, w: beside ? day.columns : GRID_COLUMNS, h: dayRows } : null;
  // On the wide grid in today's order the entries are laid out anew in it, a collapsed tile one row high.
  const anew = dayKeys !== null && !arranging && !narrow;
  const besides = anew ? dayPlaces(shown, dayKeys, isCollapsed, dayRect) : dayRect ? besideDay(shown, dayRect) : shown;
  // While a tile is collapsed, every entry's top on the wide grid is where the entries above it end
  // (stackedPlaces), in the grid's measures: a bar is followed one gap below by what stood under it; in
  // today's order no free row is kept, as nobody left one. Only the cells' styles change, so no frame
  // reloads. On a phone the column closes up by itself.
  const collapsedAny = collapsing && !narrow && besides.some(isCollapsed);
  const tops = collapsedAny
    ? stackedPlaces<Rect & Partial<PinnedEntry>>(dayRect ? [dayRect, ...besides] : besides, (entry) => entry !== dayRect && isCollapsed(entry as PinnedEntry), anew ? 'closed' : 'kept').slice(dayRect ? 1 : 0)
    : null;
  // A wall (looks.ts, `mosaic`) has no half rows: there a collapsed tile takes a whole one.
  const placed = mosaic && tops ? besides.map((entry, order) => ({ ...entry, y: wholeRows(tops[order]!), h: isCollapsed(entry) ? 1 : entry.h })) : besides;
  const stacked = mosaic ? null : tops;
  // Its free places hold a piece of the pattern; one a tile would not fit into stays plain.
  const open = mosaic && !arranging && !narrow ? openPlaces(dayRect ? [dayRect, ...placed] : placed) : [];
  const onDue = useMemo(() => dueTokens(tokens) ?? tokens, [tokens]);
  const onFolder = useMemo(() => folderTokens(tokens), [tokens]);
  const zone = { board, tokens, client, triggers, trouble, tileProps, onSecrets, onProjects, onHub, titleOf };
  const gridRef = arrange.gridRef;
  /** The entry that moved last on a phone and which way, so that the focus stays with it. */
  const [moved, setMoved] = useState<{ key: string; by: -1 | 1 } | null>(null);
  useEffect(() => {
    if (!moved) return;
    setMoved(null);
    const controls = gridRef.current?.querySelector<HTMLElement>(`.arrange-phone[data-key="${CSS.escape(moved.key)}"]`);
    // The same direction while there is one; at the column's end, the other.
    const button = controls?.querySelector<HTMLElement>(`[data-by="${moved.by}"]`) ?? controls?.querySelector<HTMLElement>('[data-by]');
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  }, [moved, gridRef]);
  const moveOnPhone = (index: number, key: string, by: -1 | 1) => {
    const next = movedOnPhone(entries, index, by);
    const entry = entries[index];
    if (!next || !entry) return;
    setMoved({ key, by });
    const place = phoneOrder(next).indexOf(next[index]!) + 1;
    onArrange(next, t('{title}: place {n} of {count}.', { title: nameOf(entry), n: place, count: next.length }));
  };
  // In a list the open entries come first, then the lines; both columns count their rows of one line.
  const inList = list && listPlaces(column, list.open, beside && day ? dayRows : 0);
  const onLine = useMemo(() => lineTokens(tokens), [tokens]);
  // By place: down the column, or on the wide grid row by row.
  const entriesKeyed = keyed(shown);
  const byPlace = entriesKeyed
    .map(({ key, entry, order }) => ({ key, column: inList ? inList.get(entry)!.at : column.indexOf(entry), at: placed[order] ?? entry }))
    .sort((a, b) => (narrow ? a.column - b.column : a.at.y - b.at.y || a.at.x - b.at.x));
  const turn = useStandingOrder(byPlace.map(({ key }) => key));
  const standing = [...entriesKeyed].sort((a, b) => turn(a.key) - turn(b.key));
  return (
    <section className="zone zone-pinned" aria-label={label}>
      <div className="grid" ref={gridRef} data-list={list ? '' : undefined} data-stacked={stacked ? '' : undefined} data-arranging={arranging ? '' : undefined} data-narrow={narrow ? '' : undefined}>
        {day?.part({
          columns: dayRect?.w ?? (list ? day.columns : GRID_COLUMNS),
          style: dayRect ? { gridColumn: `1 / span ${dayRect.w}`, gridRow: `1 / span ${dayRect.h}` } : list && beside ? { gridColumn: 1, gridRow: `1 / span ${dayRows}` } : {},
          onRows: setDayRows,
        })}
        {standing.map(({ key, entry, order }) => {
          const listed = inList?.get(entry);
          const at = listed?.at ?? column.indexOf(entry);
          const place = stacked?.[order];
          const style = {
            ...arrange.cellStyle(order, placed[order] ?? entry),
            ...(listed && beside ? { gridColumn: listed.open ? 2 : 1, gridRow: `${listed.row} / span ${listed.rows}` } : {}),
            '--order': at,
            ...(place ? { '--top': `max(${place.top.map(gridLength).join(', ')})`, '--height': gridLength(place.height) } : {}),
          } as React.CSSProperties;
          const collapsed = isCollapsed(entry);
          const isDue = !isFolder(entry) && due.has(entry.widget);
          /** The page's words on its line, where the tile has no form of one line: what it says in Today, or a folder's tiles; undefined for one that is open, or in a grid. */
          const line = !listed || listed.open ? undefined : isFolder(entry) ? phoneCover(entry).map((tile) => titleOf(tile.widget)).join(', ') : list?.words.get(entry.widget)?.text || t('Open');
          return (
            <div
              className="cell"
              key={key}
              style={style}
              data-moving={arrange.isMoving(order) ? '' : undefined}
              data-folder={isFolder(entry) ? entry.folder : undefined}
              data-collapsed={collapsed ? '' : undefined}
              data-due={isDue ? '' : undefined}
              data-line={line === undefined ? undefined : ''}
              data-opened={line !== undefined && !isFolder(entry) && entry.widget === opened ? '' : undefined}
              data-drop={arrange.dropOn(order)}
              data-new={newOf(entry)}
            >
              {isFolder(entry) ? (
                <FolderCover folder={entry} name={nameOf(entry)} zone={{ ...zone, tokens: line === undefined ? onFolder : onLine }} menu={folderMenu?.(entry)} line={line} />
              ) : (
                <Tile
                  name={entry.widget}
                  board={board}
                  tokens={line !== undefined ? onLine : isDue ? onDue : tokens}
                  line={line}
                  client={client}
                  triggers={triggers}
                  zone="pinned"
                  folder={folder}
                  {...tileProps(entry.widget)}
                  onSecrets={onSecrets}
                  onProjects={onProjects}
                  onHub={onHub}
                  places={placesOf(entry.widget, folder)}
                  collapse={collapse && !arranging ? { collapsed, disabled: !collapse.online, onToggle: () => collapse.onChange(entry.widget, !collapsed === quiet(entry.widget) ? null : !collapsed) } : undefined}
                />
              )}
              {arrange.layer(order, entry)}
              {arranging && narrow && (
                <PhoneMoves
                  entryKey={key}
                  title={nameOf(entry)}
                  folder={isFolder(entry)}
                  first={at === 0}
                  last={at === column.length - 1}
                  onMove={(by) => moveOnPhone(order, key, by)}
                />
              )}
            </div>
          );
        })}
        {open.map(({ x, y, w, h }) =>
          w > 1 ? (
            <Ornament key={`open:${x}:${y}`} mosaic={mosaic} name={boardTitle(board.board.title)} x={x} y={y} columns={w} rows={h} style={{ gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` }} />
          ) : (
            <div key={`open:${x}:${y}`} className="open-place" aria-hidden="true" style={{ gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` }} />
          ),
        )}
        {arrange.target}
      </div>
    </section>
  );
}

interface ListPlace {
  open: boolean;
  /** Its turn: the open entries first, then the lines. */
  at: number;
  /** Its first row in its column, from 1, and how many it takes. */
  row: number;
  rows: number;
}

/** Where the entries of a list stand (looks.ts, `list`): one row a line, under `above` rows of the day, and the open ones in the column beside. */
function listPlaces(column: readonly PinnedEntry[], open: readonly string[], above: number): Map<PinnedEntry, ListPlace> {
  const places = new Map<PinnedEntry, ListPlace>();
  const shown = open.map((key) => column.find((entry) => entryKey(entry) === key)).filter((entry) => entry !== undefined);
  let row = 1;
  for (const entry of new Set(shown)) {
    const rows = openRows(entry.h * GRID_ROW_HEIGHT + (entry.h - 1) * GRID_GAP);
    places.set(entry, { open: true, at: places.size, row, rows });
    row += rows;
  }
  let line = above + 1;
  for (const entry of column) if (!places.has(entry)) places.set(entry, { open: false, at: places.size, row: line++, rows: 1 });
  return places;
}

/**
 * Above the tiles while they stand in today's order: which routine arranged them, and the way back
 * to the person's own order for the rest of the day (the hub drops today's order; the board follows
 * its `board` event).
 */
function ArrangedLine({ arranged, onOwn }: { arranged: ArrangedShown; onOwn: () => void }) {
  return (
    <p className="arranged-line" data-testid="arranged-line">
      <span className="arranged-line-text">{t('Arranged for today by {routine}', { routine: arranged.routine })}</span>
      <button type="button" className="link-button arranged-line-own" onClick={onOwn}>
        {t('Use my own order')}
      </button>
    </p>
  );
}

/**
 * Arranging on a phone, over one entry of the column: up and down in the column (the phone's own
 * order; the wide grid stays as it is). Things to press of 44 px; the first entry has no way up and
 * the last none down. The layer lets a swipe scroll the board.
 */
function PhoneMoves({ entryKey, title, folder, first, last, onMove }: { entryKey: string; title: string; folder: boolean; first: boolean; last: boolean; onMove: (by: -1 | 1) => void }) {
  return (
    <div className="arrange-phone" role="group" aria-label={folder ? t('Folder {title}', { title }) : title} data-key={entryKey}>
      {!first && (
        <button type="button" className="arrange-phone-button" data-by="-1" aria-label={t('Move {title} up', { title })} title={t('Move up')} onClick={() => onMove(-1)}>
          <MoveUpIcon size={18} />
        </button>
      )}
      {!last && (
        <button type="button" className="arrange-phone-button" data-by="1" aria-label={t('Move {title} down', { title })} title={t('Move down')} onClick={() => onMove(1)}>
          <MoveDownIcon size={18} />
        </button>
      )}
    </div>
  );
}

/**
 * A folder on the board: its bar names it and opens its page. With a cover tile, that tile's cover
 * and a line at its foot that names the folder's tiles, the cover tile first and in bold. Without one,
 * the page makes the cover: a line per tile (its title, then the tile itself in its form of one line),
 * as many as fit and at most four, and the rest named in one line. A press on the lines opens the
 * folder; the tiles in them take no pointer and no keyboard. Either way its menu is the folder's: what
 * there is to do with one of its tiles, the cover tile too, is in the folder. As one `line` of a list the
 * folder shows its cover tile's form of one line, or the names of its tiles (`line`).
 */
function FolderCover({ folder, name, zone, menu, line }: { folder: PinnedFolder; name: string; zone: Omit<ZoneProps<never>, 'entries'>; menu: ReactNode; line?: string }) {
  const { board, tokens, client, titleOf } = zone;
  // On a narrow screen the folder's tiles in its column's order, its cover tile still first.
  const narrow = useNarrow();
  const tiles = narrow ? phoneCover(folder) : folderTiles(folder);
  const open = () => openFolder(folder.folder);
  // The one mark of a tile, when any tile of the folder has something wrong; what waits for an answer is only among the notices.
  const wrongOne = (widget: string) => tileWrong(board, widget, zone.triggers, zone.trouble[widget] !== undefined);
  const wrong = tiles.some((tile) => wrongOne(tile.widget));
  const news = <FolderNewsLine client={client} board={board} tiles={tiles.map((tile) => tile.widget)} titleOf={titleOf} title={name} onOpen={open} />;
  if (folder.cover !== undefined) {
    const foot = (
      <p className="folder-foot" onClick={open}>
        {tiles.map((tile, index) => (
          <Fragment key={tile.widget}>
            {index > 0 && ', '}
            {index === 0 ? <strong>{titleOf(tile.widget)}</strong> : titleOf(tile.widget)}
          </Fragment>
        ))}
      </p>
    );
    return (
      <Tile
        name={folder.cover}
        board={board}
        tokens={tokens}
        client={client}
        triggers={zone.triggers}
        zone="pinned"
        {...zone.tileProps(folder.cover)}
        onSecrets={zone.onSecrets}
        onProjects={zone.onProjects}
        onHub={zone.onHub}
        folderCover={{ name, open, foot, news, menu, wrong }}
        line={line}
      />
    );
  }
  const count = folderLines(folder.h, STYLE_LOOKS[tokens.style].gap);
  const lines = tiles.slice(0, count);
  const rest = tiles.slice(count).map((tile) => titleOf(tile.widget));
  return (
    <article className="tile folder-cover" data-zone="pinned" data-line={line === undefined ? undefined : ''} aria-label={name}>
      <header className="tile-bar">
        <button type="button" className="tile-title tile-title-button" aria-label={t('Open {title}', { title: name })} onClick={open}>
          <FolderIcon size={14} />
          {name}
        </button>
        {wrong && (
          <span className="tile-alert tile-mark" role="img" aria-label={t('Something is wrong with {title}. The notifications say what.', { title: name })} title={t('Something is wrong. The notifications say what.')}>
            <AlertIcon size={14} />
          </span>
        )}
        {menu && <span className="tile-actions">{menu}</span>}
      </header>
      {news}
      <div className="folder-lines" onClick={open}>
        {lines.map((tile) => (
          <div className="folder-line" key={tile.widget} data-line={tile.widget}>
            <div className="folder-line-head">
              <span className="folder-line-title">{titleOf(tile.widget)}</span>
              {/* A tile of the folder that has something wrong, a broken one too (whose line has nothing else): the bar's sign. */}
              {wrongOne(tile.widget) && (
                <span className="tile-alert folder-line-mark" role="img" aria-label={t('Something is wrong with {title}. The notifications say what.', { title: titleOf(tile.widget) })} title={t('Something is wrong. The notifications say what.')}>
                  <AlertIcon size={12} />
                </span>
              )}
            </div>
            <TileLine name={tile.widget} board={board} tokens={tokens} client={client} />
          </div>
        ))}
        {rest.length > 0 && <p className="folder-also">{lines.length > 0 ? t('Also: {names}', { names: rest.join(', ') }) : rest.join(', ')}</p>}
      </div>
      <LineWords line={line} />
    </article>
  );
}

/** A folder's tiles as its cover names them on a narrow screen: its cover tile first, then the rest in the phone's order. */
function phoneCover(folder: PinnedFolder): PinnedTile[] {
  const order = phoneOrder(folder.subTiles);
  const cover = order.find((t) => t.widget === folder.cover);
  return cover ? [cover, ...order.filter((t) => t !== cover)] : order;
}

/** In place of the tiles while the workspace is not ready; a workspace that failed says so. */
function WorkspaceWait({ message }: { message: { text: string; said?: Said | null } | null }) {
  return (
    <div className="board-wait" role="status" data-testid="workspace-wait">
      {!message && <SpinnerIcon size={16} />}
      {/* A workspace that could not be made: the hub's sentence in the page's language. */}
      <p>{message ? saidText(message.text, message.said) : t('Your board is still being set up. It appears here in a moment.')}</p>
    </div>
  );
}

function EmptyBoard({ server, noWorkspace, noBuilder, withCard, onConnectAi, onSuggest }: { server: boolean; noWorkspace: boolean; noBuilder: boolean; withCard: boolean; onConnectAi: () => void; onSuggest: (() => void) | undefined }) {
  // An empty board of a person's own suggests tiles (the First steps card's first step, again) and
  // points to the gallery; then, without a workspace, to the offer to connect an AI (there is no builder yet); with
  // the builder, to it; without the builder (switched off by an administrator), the one sentence that
  // says so. Where the person cannot be asked (another view of it), only the sentence. Below the First
  // steps card, which shows the next step itself, only the way back to its first.
  if (server) {
    const gallery = (
      <a href="/gallery" onClick={linkTo('/gallery')}>
        {t('the gallery')}
      </a>
    );
    const then = withCard ? null : noBuilder ? (
      <p className="empty-text" data-testid="no-builder">
        {noBuilderSentence()}
      </p>
    ) : noWorkspace ? (
      <p className="empty-text">
        {tx('For tiles made just for you, {connect}.', {
          connect: (
            <button type="button" className="link-button" onClick={onConnectAi}>
              {t('connect your AI')}
            </button>
          ),
        })}
      </p>
    ) : (
      <p className="empty-text">{t('Or tell the builder what you’d like to see.')}</p>
    );
    return (
      <div className="empty">
        <p className="empty-title">{t('Nothing here yet.')}</p>
        {onSuggest && (
          <p className="empty-suggest">
            <button type="button" className="button button-primary" onClick={onSuggest}>
              {t('Suggest tiles')}
            </button>
          </p>
        )}
        <p className="empty-text">{onSuggest ? tx('or take one from {gallery}.', { gallery }) : tx('Take one from {gallery}.', { gallery })}</p>
        {then}
      </div>
    );
  }
  return (
    <div className="empty">
      <p className="empty-title">{t('Nothing on the board yet')}</p>
      <p className="empty-text">
        {tx('Ask the builder for a tile. Each one lives in {folder}, and {file} says where it goes.', {
          // i18n-ignore: a folder and a file of the workspace
          folder: <code>widgets/&lt;name&gt;/</code>,
          // i18n-ignore
          file: <code>board.json</code>,
        })}
      </p>
    </div>
  );
}
