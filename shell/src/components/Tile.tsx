import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  hasOwnPage,
  hasPinnedWidget,
  isFarOwner,
  isFolder,
  parseWidgetRef,
  refreshes,
  type AccountUser,
  type Audience,
  type BoardResponse,
  type EmbedInfo,
  type EndedShare,
  type GivenAway,
  type Problem,
  type SiteInfo,
  type RefreshStatus,
  type RefreshWindow,
  type ShareAccess,
  tokensForAnotherAccount,
  type ThemeTokens,
  type TilePeople,
  type TileServer,
  type WidgetRoutine,
} from '../shared/index.ts';
import { canReach, errorSentence, HubError, isWaking, notWoken, type BoardClient, type DataSource, type TriggerState, type WriteHow } from '../client.ts';
import { useAsksForKey } from '../asking.ts';
import { changeRequest } from '../gallery.ts';
import { focusByPage } from '../focus.ts';
import { fullTime, relativeTime, useNow, useSearch } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import type { TileMenuEntry } from '../parts/TileMenuPopover.tsx';
import { ask } from '../server/index.ts';
import { initials } from './people.ts';
import {
  AlertIcon,
  BackIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  FolderIcon,
  GlobeIcon,
  KeyIcon,
  LinkIcon,
  LockIcon,
  PageIcon,
  ReloadIcon,
  ExpandIcon,
  SearchIcon,
  ShrinkIcon,
  SpinnerIcon,
  UsersIcon,
} from './icons.tsx';
import { JobStrip, JobsWindow, useHasJobs, useJobRunning } from './Jobs.tsx';
import { EmbedBody, EmbedNote } from './Embed.tsx';
import { EmbedConsentDialog } from './EmbedConsent.tsx';
import { SiteBody, siteProblems } from './Site.tsx';
import { PushAddressDialog, TileMenu, type TilePhone, type TileSwitch } from './PushAddress.tsx';
import { chatAboutRun } from './Chat.tsx';
import { WidgetFrame } from './WidgetFrame.tsx';
import { saidText } from '../i18n/said.ts';
import { WidgetHistoryDialog } from './WidgetHistory.tsx';
import { ScriptBody, ScriptDialog } from './Script.tsx';
import { waitingWord } from './Waking.tsx';
import { TileUpdateDialog } from './TileUpdate.tsx';
import { useTileFiles } from './TileFiles.tsx';
import { PeopleStep } from './People.tsx';
import { farPerson, UnprovenMark } from './OtherServers.tsx';
import { TileAsks } from './AskOthers.tsx';
import { newsSwitch, tellsNews, TileNewsLine } from './TileNews.tsx';
import { useAsks, useFrameAsks, usePreparedAsks, waitsForMe, type AskStart } from '../asks.ts';
import { hasSettings } from './ProjectSettings.tsx';
import { TileSetupCard, useProject, useTileSetup } from './TileSetup.tsx';
import { tileRunLine, TileRunCard, TileRunDialog, waitsForYes } from './TileRun.tsx';
import { hasAssistantHere, notesOfTile } from '../rules/assistants.ts';
import { KnowsWindow } from '../parts/knows-window.ts';
import { place } from '../parts/offers.ts';
import { graphHere, graphShown, openTile, setSheetGraph } from '../sheet.ts';
import { useLooked } from '../looked.ts';
import { keepEmpty, lastEmpty, setQuiet } from '../collapse.ts';
import { useFit } from '../fit.ts';
import { assistantName, endedSentence, endedText, endedTitle, joinAnd, shownConnect, shownTitle } from '../tile-names.ts';
import { wall } from '../wall.ts';

/**
 * Where a tile is shown: on the board or in a folder (`pinned`), on Shared with me (`shared`), each as
 * its cover, whose title opens it; or opened, in its sheet (`full`).
 */
type Zone = 'pinned' | 'full' | 'shared';

interface TileProps {
  name: string;
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  zone: Zone;
  /** Server mode: restores and refreshes the owner started, for this tile's refresh state. */
  triggers?: readonly TriggerState[];
  /** Server mode, the user's own widgets: who sees it (a badge on every shared tile). */
  audience?: Audience;
  /** The people on other servers it is shared with or offered to; they are in no audience of this server. */
  away?: readonly GivenAway[];
  /** Server mode, the user's own widgets: opens the share dialog. */
  onShare?: (name: string) => void;
  /** Server mode: opens the settings at Secrets, for a widget whose script misses one. */
  onSecrets?: () => void;
  /** Server mode: opens the settings at Projects, for a tile whose project is not there or failed, or at its project's card. */
  onProjects?: (project?: string) => void;
  /** In its sheet: closes it. */
  onClose?: () => void;
  /** In its sheet: the id of its title, which names the sheet. */
  titleId?: string;
  /** The key of the folder it is in, on that folder's page: it opens there, over the folder. */
  folder?: string | null;
  /** The cover of a folder: its bar names the folder and opens it, and its foot names the folder's tiles. */
  folderCover?: FolderCoverOf;
  /** The board lives on the hub: a tile that needs a workspace says so. */
  onHub?: boolean;
  /**
   * The board's commands in its menu: where it stands (into a folder, out of one, its folder's cover,
   * off the board), and arranging the page it is on, wherever the board can be arranged.
   */
  places?: readonly TileMenuEntry[];
  /** In its sheet: its size, as large as the window or not. */
  full?: SheetFull;
  /** On the board or a folder's page, outside arranging: whether it is collapsed to its bar, and the person's control. */
  collapse?: TileCollapse;
  /** One line of the list (looks.ts, `list`): the words the page has for it where the tile has no form of one line. */
  line?: string;
}

/**
 * What stands on a tile's line of the list in place of the tile itself, where its page has no form of one
 * line or shows none now (`data-line` of the body, fit.ts; the look's CSS shows one or the other).
 */
export function LineWords({ line }: { line: string | undefined }) {
  return line === undefined ? null : <p className="tile-line-words">{line}</p>;
}

/**
 * A tile that can be collapsed to its bar: whether it is now (the person's choice, else what its page
 * says), whether the control is greyed (the workspace is offline: the choice is kept with the board),
 * and the press on it.
 */
interface TileCollapse {
  collapsed: boolean;
  disabled: boolean;
  onToggle: () => void;
}

/**
 * What a tile's page says of itself, for its collapse: the last report, from this browser until the
 * page says it anew. While the page is shown (`framed`: no card stands in its place) and says it is
 * empty, the tile is collapsed by itself (`quiet`), which the grid learns (setQuiet); only where it can
 * collapse. `onEmpty` takes the page's reports.
 */
function useSelfCollapse(handle: string, widget: string, collapse: TileCollapse | undefined, framed: boolean): { quiet: boolean; onEmpty: (empty: boolean) => void } {
  const [empty, setEmpty] = useState(() => lastEmpty(handle, widget));
  const publishes = collapse !== undefined;
  // What it is by itself, whatever the person chose: the grid compares a press with it (Board.tsx).
  const quiet = framed && empty;
  // Before the paint, so that the grid lays it out collapsed from the first frame on.
  useLayoutEffect(() => {
    if (!publishes) return;
    setQuiet(widget, quiet);
    return () => setQuiet(widget, false);
  }, [publishes, widget, quiet]);
  const onEmpty = useCallback(
    (next: boolean) => {
      setEmpty(next);
      keepEmpty(handle, widget, next);
    },
    [handle, widget],
  );
  return { quiet, onEmpty };
}

/**
 * What a tile's body holds, for its height in the phone's column (styles.css): its page's frame, of
 * which it shows the band its cover draws (fit.ts); a card of the page's own (a set-up, a question, an
 * error), as high as it is; or an embed or a site, at the full height.
 */
type BodyFit = 'frame' | 'card' | 'full';

/**
 * Under a cover in the phone's column whose drawn content runs below its frame: a fade over the last of
 * it, and More, which opens the tile, on a line of its own, so that it never lies over a row's date. Shown only there (styles.css, `data-more` from fit.ts).
 */
function TileMore({ title, onOpen }: { title: string; onOpen: () => void }) {
  return (
    <div className="tile-more">
      <button type="button" className="tile-more-button" aria-label={t('More of {title}', { title })} onClick={onOpen}>
        {t('More')}
      </button>
    </div>
  );
}

/** An opened tile's size: as large as the window or not, and the change of it. */
interface SheetFull {
  on: boolean;
  toggle: () => void;
}

/**
 * A folder whose cover is one of its tiles: its name, how it opens, the line that names its tiles,
 * and its one mark when another of its tiles has something wrong.
 */
interface FolderCoverOf {
  name: string;
  open: () => void;
  foot: React.ReactNode;
  /** Which of its tiles others changed, in place of the cover tile's own line. */
  news: React.ReactNode;
  /** The folder's own menu, in place of the cover tile's, which the tile has in its folder. */
  menu: React.ReactNode;
  wrong?: boolean;
}

/**
 * Whether one of the person's own tiles has something wrong, as its one mark says: its frame stopped
 * or threw (`troubled`), its refresh has a strip (tileStrips), its routine failed, or a file of it has
 * a problem. The cover of a folder carries the mark when any of its tiles has it. `asks`: the tile's
 * strip is in view and asks for the key its script misses, so the mark leaves that out.
 */
export function tileWrong(board: BoardResponse, name: string, triggers: readonly TriggerState[], troubled: boolean, asks = false): boolean {
  if (parseWidgetRef(name)) return false;
  const info = board.widgets[name];
  // One that cannot be shown: a file of it is broken (a tile that is not there at all has no problem).
  if (!info) return problemsFor(board.problems, name).length > 0;
  return troubled || (!asks && tileTrouble(info, board, lastRefresh(triggers, name))) || info.routine?.lastRun?.ok === false || problemsFor(board.problems, name).length > 0;
}

/** The last refresh the person started for a tile, as the page knows it. */
function lastRefresh(triggers: readonly TriggerState[], name: string): TriggerState | undefined {
  return triggers.filter((t) => t.type === 'refresh' && t.widget === name).at(-1);
}

type WidgetInfo = NonNullable<BoardResponse['widgets'][string]>;

/**
 * The one strip of a tile's refresh, if any: the secrets its last run missed (that first, whatever else
 * went wrong: setting them is what helps), a refresh the person asked for that did not run, or a last
 * run that failed (not while another runs). The script's own words are not on the tile: the notices
 * and the tile's menu have them.
 */
type RefreshStrip =
  | { kind: 'secrets'; names: readonly string[] }
  | { kind: 'retrying' }
  | { kind: 'not-run'; trigger: TriggerState }
  | { kind: 'failed' };

/**
 * `reachable`: whether what runs the script is there to run it. A secret the person entered starts a
 * run at once, and until that ends the strip says so, in the place of what the last run missed.
 */
function refreshStrip(info: WidgetInfo, trigger: TriggerState | undefined, reachable: boolean): RefreshStrip | null {
  if (info.routine || !info.refresh) return null;
  const missing = info.refresh.missingSecrets ?? [];
  if (info.refresh.retrying && reachable && (missing.length > 0 || info.refresh.ok === false)) return { kind: 'retrying' };
  if (missing.length > 0) return { kind: 'secrets', names: missing };
  if (trigger?.status === 'failed') return { kind: 'not-run', trigger };
  if (info.refresh.ok === false && trigger?.status !== 'pending') return { kind: 'failed' };
  return null;
}

/**
 * The strips under one of the person's own tiles' bar, in their order: its refresh's one strip, where
 * its script runs, that it needs a workspace, a job of it that runs, a routine's error. OwnTile draws
 * them from this, and stripShown says from it whether any shows.
 */
interface TileStrips {
  refresh: RefreshStrip | null;
  runLine: string | null;
  needsWorkspace: boolean;
  job: boolean;
  routineError: string | null;
}

/** Whether the strip of a tile's refresh is about something wrong: not while it is being tried again. */
function tileTrouble(info: WidgetInfo, board: BoardResponse, trigger: TriggerState | undefined): boolean {
  const strip = refreshStrip(info, trigger, runsNow(info, board));
  return strip !== null && strip.kind !== 'retrying';
}

/** Whether the tile's script can run now: its connector is connected, else the workspace is there. */
function runsNow(info: WidgetInfo, board: BoardResponse): boolean {
  return info.runsAt ? info.runsAt.online === true : canReach(board.workspace);
}

function tileStrips({ info, board, onHub, runsAt, jobRunning, routineError, trigger }: {
  info: WidgetInfo;
  board: BoardResponse;
  onHub: boolean;
  /** Where its script runs at the person's connector, on the owner's draft board. */
  runsAt: Parameters<typeof tileRunLine>[0] | undefined;
  jobRunning: boolean;
  routineError: string | null;
  trigger: TriggerState | undefined;
}): TileStrips {
  const server = board.mode === 'server';
  const page = hasOwnPage(info.manifest);
  return {
    refresh: refreshStrip(info, trigger, runsNow(info, board)),
    runLine: runsAt ? tileRunLine(runsAt) : null,
    // On a board that lives on the hub, a tile whose script, query or job only a workspace runs stays as
    // it is and shows what it last had; it says so.
    needsWorkspace:
      server && onHub && !canReach(board.workspace) && (page || refreshes(info.manifest)) && (info.manifest.refresh !== undefined || info.manifest.connect !== undefined || info.manifest.jobs !== undefined || info.manifest.queries !== undefined),
    // Jobs are offered on the owner's draft board only.
    job: jobRunning && server && (board.view ?? 'draft') === 'draft' && page && info.manifest.jobs !== undefined,
    routineError,
  };
}

/** Whether a strip shows under the bar: then the tile has something to tell, and never collapses by itself. */
function stripShown(strips: TileStrips): boolean {
  return strips.refresh !== null || strips.runLine !== null || strips.needsWorkspace || strips.job || strips.routineError !== null;
}

/** Problems that belong to one widget's directory. */
function problemsFor(problems: readonly Problem[], name: string): Problem[] {
  const dir = `widgets/${name}`;
  return problems.filter((p) => p.file === dir || p.file.startsWith(`${dir}/`));
}

/**
 * One board entry: the user's own widget, a widget someone shares (`@owner/name`), or a reference
 * to one that is not, or no longer, shared with the user.
 */
export function Tile(props: TileProps) {
  const { name, board, tokens, client, zone, onClose, titleId, folder = null, folderCover, places, full, collapse, line } = props;
  const ref = parseWidgetRef(name);
  if (!ref) return board.widgets[name]?.manifest.kind === 'memory' ? <MemoryTile {...props} /> : <OwnTile {...props} />;
  const info = board.widgets[name];
  const opener = folderCover?.open ?? (zone === 'full' ? undefined : () => openTile(name, 'board', folder));
  const fuller = folderCover || zone === 'full' ? undefined : () => openTile(name, 'board', folder, true);
  if (!info?.shared) {
    return (
      <NotSharedTile
        reference={name}
        ended={board.ended?.[name]}
        onOpen={opener}
        onClose={onClose}
        titleId={titleId}
        folderCover={folderCover}
        zone={zone}
        places={places}
        collapse={collapse}
        line={line}
        takeOff={
          (board.view ?? 'draft') === 'draft' && hasPinnedWidget(board.board.pinned, name)
            ? { run: () => client.takeOffBoard(name), possible: props.onHub === true || canReach(board.workspace) }
            : undefined
        }
      />
    );
  }
  return (
    <SharedTile
      client={client}
      dataKey={name}
      name={ref.name}
      title={shownTitle(info.manifest)}
      owner={info.shared.owner}
      server={info.shared.server}
      revision={info.revision}
      url={info.url}
      tokens={tokens}
      source={client}
      zone={zone}
      onOpen={opener}
      onClose={onClose}
      titleId={titleId}
      embed={info.embed}
      site={info.site}
      access={info.shared.access}
      viewer={board.user}
      changesWait={client.getState().waitingTiles.includes(name)}
      write={info.shared.access === 'edit' ? (data, base, how) => client.putData(name, data, base, how) : undefined}
      people={info.people}
      onPeopleAnswer={(answer) => client.answerPeople(name, answer)}
      myName={client.getState().me?.name ?? null}
      folderCover={folderCover}
      places={places}
      phone={phoneSwitch(board, name, client, !hasOwnPage(info.manifest))}
      news={newsSwitch(board, name, client)}
      onFull={fuller}
      full={full}
      collapse={collapse}
      line={line}
    />
  );
}

/**
 * The tile menu's way into the chat about a tile: a tile of the person's standing on the board has one;
 * a tile inside a folder talks in the folder's chat, which the folder's own menu offers.
 */
function chatAbout(board: BoardResponse, client: BoardClient, name: string, title: string): (() => void) | undefined {
  if (board.mode !== 'server') return undefined;
  return board.board.pinned.some((entry) => !isFolder(entry) && entry.widget === name) ? chatAboutRun(client, name, title) : undefined;
}

/**
 * "Change this tile…": the chat at the builder, with the request for this tile begun in its field and
 * nothing sent. On the owner's draft board, where there is a builder to ask: not on a board that lives
 * on the hub, nor where an administrator switched it off.
 */
function changeTile(board: BoardResponse, client: BoardClient, name: string, onHub: boolean): (() => void) | undefined {
  if (board.mode !== 'server' || (board.view ?? 'draft') !== 'draft' || onHub || client.getState().noBuilder) return undefined;
  return () => client.tellBuilder(changeRequest(name));
}

/**
 * The switch that sends a tile's lines in Today to the person's phone too: on their own board, while
 * Telegram is paired (the board says which tiles are on), for a tile that can say lines (not an embed
 * or a site).
 */
function phoneSwitch(board: BoardResponse, key: string, client: BoardClient, noLines: boolean): TilePhone | undefined {
  const phone = board.phone;
  if (!phone || noLines || (board.view ?? 'draft') !== 'draft') return undefined;
  const on = phone.on.includes(key);
  return { on, held: phone.held.includes(key), toggle: () => void client.setPhone(key, !on).catch(() => {}) };
}

/** What the tile Memory holds, which the notes have (page/notes.tsx): at rest, opened, and in one line. */
export const MemoryBody = place<{ as: 'rest' | 'opened' | 'line'; onOpen?: () => void }>();

/** The graph of a tile's notes in its place, begun at one of them or with all; both ways back lead to the tile, one to a note of it. */
export const TileGraph = place<{ tile: string; at: string | null; onClose: () => void; onOpen: (note: string) => void }>();

/**
 * What the assistant knows, drawn by the page (`MemoryBody`) and for the person alone. So nothing is
 * offered here that would hand a tile on, put something into it or tell somebody else of it; and a
 * wall, which has taken it off its board already (Board.tsx), draws nothing of it either.
 */
function MemoryTile({ name, board, client, zone, onClose, titleId, folder = null, folderCover, places, full, collapse, line }: TileProps) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [knowsOpen, setKnowsOpen] = useState(false);
  if (wall) return null;
  const title = shownTitle(board.widgets[name]!.manifest);
  const displayTitle = folderCover?.name ?? title;
  const opener = folderCover?.open ?? (zone === 'full' ? undefined : () => openTile(name, 'board', folder));
  const fuller = folderCover || zone === 'full' ? undefined : () => openTile(name, 'board', folder, true);
  const collapsed = collapse?.collapsed === true;
  return (
    <article className="tile" data-widget={name} data-kind="memory" data-zone={zone} data-state="ok" data-collapsed={collapsed ? '' : undefined} data-line={line === undefined ? undefined : ''} aria-label={displayTitle}>
      <TileBar
        title={displayTitle}
        mark={tileWrong(board, name, [], false) || folderCover?.wrong === true}
        onOpen={opener}
        onClose={onClose}
        titleId={titleId}
        folder={folderCover !== undefined}
        onFull={fuller}
        full={full}
        collapse={collapse}
        menu={folderCover ? folderCover.menu : <TileMenu title={title} onKnows={hasAssistantHere(board, state.workspaceMode === 'hub') ? { label: t('What your assistant knows'), open: () => setKnowsOpen(true) } : undefined} places={places} />}
      />
      {folderCover?.news}
      <div className="tile-body" data-fit={zone === 'pinned' ? 'full' : undefined} inert={collapsed}>
        <MemoryBody as={zone === 'full' ? 'opened' : 'rest'} onOpen={opener} />
      </div>
      {line !== undefined && <MemoryBody as="line" />}
      {folderCover?.foot}
      {knowsOpen && <KnowsWindow set={null} onClose={() => setKnowsOpen(false)} />}
    </article>
  );
}

function OwnTile({
  name,
  board,
  tokens,
  client,
  zone,
  triggers = [],
  audience,
  away = [],
  onShare,
  onSecrets,
  onProjects,
  onClose,
  titleId,
  folder = null,
  folderCover,
  onHub,
  places,
  full,
  collapse,
  line,
}: TileProps) {
  const info = board.widgets[name];
  const [pushOpen, setPushOpen] = useState(false);
  // The widget's own history, from the tile's menu.
  const [historyOpen, setHistoryOpen] = useState(false);
  // Updating it to the newest version of what it was taken from, from the tile's menu.
  const [updateOpen, setUpdateOpen] = useState(false);
  // What its assistant knows, from the tile's menu.
  const [knowsOpen, setKnowsOpen] = useState(false);
  // The person's own script, to change it.
  const [scriptOpen, setScriptOpen] = useState(false);
  const [fault, setFault] = useState<{ revision: string; message: string } | null>(null);
  const [runtimeError, setRuntimeError] = useState<{ revision: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [routineError, setRoutineError] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  // A tile that runs at the connector: the person chose to see it before saying yes, or opened the
  // yes from the tile's menu.
  const [notNow, setNotNow] = useState(false);
  const [homeOpen, setHomeOpen] = useState(false);
  // Its list of jobs, from its menu, under the menu's button.
  const [jobsFrom, setJobsFrom] = useState<HTMLElement | null>(null);
  const hasJobs = useHasJobs(client, name);
  const jobRunning = useJobRunning(client, name);
  const refreshRun = useRefreshRun(name, client);
  const routineRun = useRoutineRun(setRoutineError);
  const now = useNow();
  const view = board.view ?? 'draft';
  // Where its script runs at the person's connector: the owner's draft board.
  const runsAt = info && board.mode === 'server' && view === 'draft' ? info.runsAt : undefined;
  // The set-up card shows where the tile's connect script, jobs and secrets can be started today:
  // the owner's draft board, for a tile with a page of its own.
  const setup = useTileSetup({
    client,
    name,
    steps: info && board.mode === 'server' && view === 'draft' && hasOwnPage(info.manifest) ? info.manifest.setup : undefined,
    handle: board.user ?? '',
    runsAt,
    project: info?.manifest.project,
  });
  // The project the tile names, where its settings can be set: the owner's own draft board.
  const project = useProject(client, info && board.mode === 'server' && view === 'draft' && hasOwnPage(info.manifest) && client.getState().actor === null ? info.manifest.project : undefined);
  // What went wrong in its frame, for the notices, which list it among the problems while it lasts.
  const stopped = info && fault?.revision === info.revision ? fault.message : null;
  const threw = info && runtimeError?.revision === info.revision ? runtimeError.message : null;
  useEffect(() => {
    client.noteTileTrouble(name, stopped !== null ? { stopped: true, message: stopped } : threw !== null ? { stopped: false, message: threw } : null);
  }, [client, name, stopped, threw]);
  useEffect(() => () => client.noteTileTrouble(name, null), [client, name]);
  // A file for the assistant to read into the tile, chosen in its menu or dropped on it: on the owner's own
  // draft board, for a tile with contents of its own. A folder's cover is the folder's.
  const files = useTileFiles(client, board, name, folder, board.mode === 'server' && !wall && view === 'draft' && info !== undefined && hasOwnPage(info.manifest) && !folderCover);
  // At rest its title opens it, over the board or its folder, and so does a press on a free spot of
  // its cover; a folder's cover opens the folder.
  const opener = folderCover?.open ?? (zone === 'full' ? undefined : () => openTile(name, 'board', folder));
  // At rest it opens as large as the window too; a folder's cover opens the folder only.
  const fuller = folderCover || zone === 'full' ? undefined : () => openTile(name, 'board', folder, true);
  // Its page is shown, with no card in its place that wants the person (as the body below decides).
  const page = info !== undefined && hasOwnPage(info.manifest) && fault?.revision !== info.revision && !(runsAt && client.getState().actor === null && waitsForYes(runsAt) && !notNow);
  const framed = page && (!setup || (setup.known && !setup.card)) && !(info.people && info.people.answer === null);
  const trigger = lastRefresh(triggers, name);
  const strips = info ? tileStrips({ info, board, onHub: onHub === true, runsAt, jobRunning, routineError, trigger }) : null;
  // A tile with a strip under its bar has something to tell the person: never collapsed by itself.
  const changesWait = client.getState().waitingTiles.includes(name);
  const telling = changesWait || (strips !== null && stripShown(strips));
  // The owner asks the people it is shared with by name. Never for a page account the person acts for,
  // and not on a wall (wall.ts), where whoever stands in front of it would ask or answer for its account.
  const named = Boolean(audience && (audience.persons?.length || audience.lists.length > 0));
  const mayAsk = !wall && board.mode === 'server' && named && client.getState().actor === null;
  const [asking, setAsking] = useState<AskStart | null>(null);
  const asks = useAsks(board.mode === 'server' ? client : undefined, name);
  const prepared = usePreparedAsks(board.mode === 'server' ? client : undefined, name).length > 0;
  const frameAsks = useFrameAsks(asks, mayAsk);
  const { quiet, onEmpty } = useSelfCollapse(board.user ?? '', name, collapse, framed && !telling && (wall || !(prepared || asks.some(waitsForMe))));
  const collapsed = collapse?.collapsed === true;
  // The graph of its notes in the opened tile's place, which its page asked for.
  const hasGraph = zone === 'full' && graphHere(board, client.getState().actor !== null);
  const graph = graphShown(useSearch(), board, client.getState().actor !== null, name) && zone === 'full' && framed;
  const [graphAt, setGraphAt] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<{ id: string } | null>(null);
  const closeGraph = (note: string | null) => {
    setSheetGraph(false);
    setGraphAt(null);
    if (note !== null) setOpenNote({ id: note });
    const sheet = article.current?.closest<HTMLElement>('dialog');
    if (sheet) focusByPage(sheet, { preventScroll: true });
  };
  // In the phone's column: the frame's drawn band, a card as high as it is, or an embed's or a site's
  // full height. While the set-up is not known yet the frame is about to show: its band from last time.
  const bodyFit: BodyFit =
    !info ? 'card' : !hasOwnPage(info.manifest) ? (board.mode === 'server' ? 'full' : 'card') : framed || (page && setup !== null && !setup.known) ? 'frame' : 'card';
  const fit = useFit(board.user ?? '', name, zone !== 'pinned' || bodyFit !== 'frame' ? null : line === undefined ? 'band' : 'line');
  const article = useRef<HTMLElement>(null);
  const asksForKey = strips?.refresh?.kind === 'secrets' && !collapsed && line === undefined;
  useAsksForKey(name, asksForKey);
  useLooked(client, name, article, { shown: framed && !collapsed && line === undefined && tellsNews(board, name), opened: zone === 'full' });

  if (!info) {
    const problems = problemsFor(board.problems, name);
    // No folder of that name and nothing broken: a quiet empty place, not an alarm.
    const missing = problems.length === 0;
    return (
      <article
        className="tile"
        data-widget={name}
        data-zone={zone}
        data-state="error"
        data-missing={missing ? '' : undefined}
        data-collapsed={collapsed ? '' : undefined}
        data-line={line === undefined ? undefined : ''}
        aria-label={t('{name}: cannot be shown', { name })}
      >
        <TileBar
          title={folderCover?.name ?? name}
          mark={tileWrong(board, name, triggers, false) || folderCover?.wrong === true}
          onOpen={opener}
          onClose={onClose}
          titleId={titleId}
          folder={folderCover !== undefined}
          collapse={collapse}
          // One that cannot be shown can be repaired and taken off all the same.
          menu={folderCover ? folderCover.menu : <TileMenu title={name} onChange={missing ? undefined : changeTile(board, client, name, onHub === true)} places={places} />}
        />
        {folderCover?.news}
        <div className="tile-body" data-fit={zone === 'pinned' ? 'card' : undefined} inert={collapsed}>
            <TileError
              heading={t("This tile can't be shown")}
              icon={missing ? <SearchIcon size={15} /> : undefined}
              details={
                missing
                  ? [{ text: t('There is no tile called "{name}".', { name }) }]
                  : // The board's problems: the hub's sentences in the page's language by their codes.
                    problems.map((p) => ({ text: saidText(p.message, p.messageSaid), file: p.file }))
              }
            />
        </div>
        <LineWords line={line} />
        {folderCover?.foot}
      </article>
    );
  }

  const title = shownTitle(info.manifest);
  const displayTitle = folderCover?.name ?? title;
  const currentFault = fault?.revision === info.revision ? fault.message : null;
  const currentError = runtimeError?.revision === info.revision ? runtimeError.message : null;
  const shared = isShared(audience, away);
  const embed = info.embed;
  // A site of the account: no document and no data of its own.
  const site = info.manifest.kind === 'site' ? (info.site ?? { name: info.manifest.site ?? '', public: null }) : undefined;
  const script = info.manifest.kind === 'script';
  const server = board.mode === 'server';
  // A sleeping workspace is woken for what is sent for it (a job's start, a
  // refresh, a routine run now, a connection, a restore), which waits for it meanwhile and says so.
  // Without sleeping this is whether its runner is connected.
  const reachable = canReach(board.workspace);
  const waking = isWaking(board.workspace);
  // A connect script runs from the working folder, which is what the owner's draft shows.
  const connect = server && view === 'draft' && hasOwnPage(info.manifest) ? info.manifest.connect : undefined;
  // So do jobs: offered on the owner's draft board only.
  const jobs = server && view === 'draft' && hasOwnPage(info.manifest) && info.manifest.jobs !== undefined;
  // The yes to what runs at the connector is the person's own, never a page account's.
  const acting = client.getState().actor !== null;
  const yesCard = runsAt && !acting && waitsForYes(runsAt) && !notNow ? runsAt : null;
  // In the title's tooltip and the tile's menu: how current it is, and who sees it.
  const routineShown = info.routine ? routineView(info.routine, routineRun.sending, waking, now) : null;
  const refreshShown = !info.routine && info.refresh ? refreshView(info.refresh, trigger, refreshRun.sending, runsAt ? false : waking, now) : null;
  // Its refresh window, and that the workspace stays awake through it.
  const windowShown = info.manifest.refresh?.window ? windowLine(info.manifest.refresh.window, info.refresh?.windowEnded, runsAt !== undefined, now) : null;
  if (refreshShown && windowShown) refreshShown.details.push(windowShown);
  const { refresh: refreshProblem, runLine, needsWorkspace, job, routineError: routineProblem } = strips!;
  // Under "Refresh failed", the words its strip leaves out: the script's own output as it wrote it (the
  // runner's own sentence in the page's language), or why the refresh the person asked for did not run.
  const refreshWords =
    refreshProblem?.kind === 'failed' && info.refresh?.ok === false
      ? saidText(info.refresh.message.trim(), info.refresh.messageSaid) || t('The refresh script failed without an error message.')
      : refreshProblem?.kind === 'not-run' && refreshProblem.trigger.message
        ? saidText(refreshProblem.trigger.message, refreshProblem.trigger.messageSaid)
        : null;
  const notes = [routineShown?.label ?? refreshShown?.label, refreshWords, windowShown, shared ? audienceTitle(audience, away) : null].filter((note): note is string => Boolean(note));
  // A script that runs at the connector runs when the connector is there and has the yes.
  const refreshOnline = runsAt ? runsAt.state === 'approved' && runsAt.online : reachable;
  // A script of the person's own is changed in its form, where the builder may change a tile too.
  const change = changeTile(board, client, name, onHub === true);
  // Something of it is wrong: one mark in its bar; the notices say what. A key it misses is asked for by its strip alone.
  const wrong = tileWrong(board, name, triggers, currentFault !== null || currentError !== null, asksForKey) || folderCover?.wrong === true;

  return (
    <article
      ref={article}
      className="tile"
      data-widget={name}
      data-zone={zone}
      data-state={currentFault ? 'error' : 'ok'}
      data-refresh={info.refresh ? refreshState(info.refresh, trigger) : undefined}
      data-shared={shared ? '' : undefined}
      data-collapsed={collapsed ? '' : undefined}
      data-line={line === undefined ? undefined : ''}
      aria-label={displayTitle}
      {...files?.drag}
    >
      {files?.field}
      <TileBar
        title={displayTitle}
        hint={notes.join('\n')}
        mark={wrong}
        onOpen={opener}
        onClose={onClose}
        titleId={titleId}
        folder={folderCover !== undefined}
        onFull={fuller}
        full={full}
        collapse={collapse}
        quiet={quiet}
        menu={
          folderCover ? (
            folderCover.menu
          ) : server && (
            <TileMenu
              title={displayTitle}
              notes={notes}
              // A widget or site a source published from outside.
              published={info.manifest.published ?? site?.from ?? null}
              site={site?.public ?? undefined}
              onRefresh={
                routineShown && info.routine
                  ? {
                      label: t('Run the routine “{name}” now', { name: info.routine.title }),
                      disabled: routineShown.running || routineShown.waiting || !reachable,
                      title: routineShown.waiting ? t('Allow the routine in the routines panel first') : reachable ? undefined : t('Your AI is offline'),
                      run: () => void routineRun.run(info.routine!.id),
                    }
                  : refreshShown
                    ? {
                        label: t('Run the refresh script now'),
                        disabled: refreshShown.busy || !refreshOnline,
                        title: refreshOnline ? undefined : runsAt ? t('It runs at your connector “{name}”, which does not run it now', { name: runsAt.connector }) : t('Your AI is offline'),
                        run: () => void refreshRun.run(),
                      }
                    : undefined
              }
              onChat={chatAbout(board, client, name, displayTitle)}
              onFile={files?.choose}
              onChange={script ? undefined : change}
              onScript={script && change ? { disabled: !reachable, title: reachable ? undefined : t('Your AI is offline'), run: () => setScriptOpen(true) } : undefined}
              onShare={onShare && !script ? () => onShare(name) : undefined}
              onAsk={mayAsk ? () => setAsking({ from: 'menu' }) : undefined}
              phone={phoneSwitch(board, name, client, !hasOwnPage(info.manifest))}
              news={newsSwitch(board, name, client)}
              onJobs={jobs && hasJobs ? setJobsFrom : undefined}
              connect={connect ? { label: shownConnect(info.manifest) ?? connect.title, disabled: !reachable, title: reachable ? undefined : t('Your AI is offline'), run: () => void client.startConnect(name) } : undefined}
              // While a step is open, the set-up card can be brought back.
              onSetup={setup?.open ? setup.showCard : undefined}
              // Its project's settings, where the package declares some: their card under Settings, Projects.
              onProjectSettings={project && hasSettings(project.settings) && onProjects ? () => onProjects(project.name) : undefined}
              // What runs at the connector, and the yes to it.
              onHome={runsAt?.connectorId && !acting && runsAt.state !== 'refused' && runsAt.state !== 'no_files' ? () => setHomeOpen(true) : undefined}
              // Only when what it was taken from has a newer version.
              onUpdate={info.update ? { to: info.update.to, open: () => setUpdateOpen(true) } : undefined}
              // Only on the owner's draft board, for a tile of their own: a tile in a folder has the folder's assistant.
              onKnows={parseWidgetRef(name) === null && hasAssistantHere(board, client.getState().workspaceMode === 'hub') ? { label: t('What “{title}” knows', { title: assistantName(board, name, title) }), open: () => setKnowsOpen(true) } : undefined}
              onHistory={() => setHistoryOpen(true)}
              places={places}
            />
          )
        }
      >
        {embed && <EmbedNote embed={embed} />}
        {shared && <AudienceBadge audience={audience} away={away} />}
        {routineShown && !routineShown.waiting ? <RoutineStatus view={routineShown} /> : refreshShown && <RefreshStatus view={refreshShown} />}
      </TileBar>
      {refreshProblem && <RefreshProblem title={title} strip={refreshProblem} onSecrets={onSecrets} client={client} />}
      {runLine && (
        <p className="tile-needs-workspace" role="note" data-testid="tile-run-line">
          {runLine}
        </p>
      )}
      {needsWorkspace && (
        <p className="tile-needs-workspace" role="note">
          {t('This tile needs an AI of your own to stay current. It shows what it last had.')}
        </p>
      )}
      {job && <JobStrip widget={name} client={client} />}
      {changesWait && <ChangesWait />}
      {server && !wall && <TileAsks client={client} dataKey={name} title={title} asking={asking} onAsking={setAsking} />}
      {folderCover ? folderCover.news : zone === 'pinned' && <TileNewsLine client={client} dataKey={name} title={title} onOpen={opener} />}
      {routineProblem && (
        <div className="tile-refresh-error" role="alert">
          <p>{routineProblem}</p>
          <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => setRoutineError(null)}>
            <CloseIcon size={11} />
          </button>
        </div>
      )}
      <div className="tile-body" ref={fit.ref} data-fit={zone === 'pinned' ? bodyFit : undefined} inert={collapsed}>
          {embed ? (
            board.mode === 'server' ? (
              <EmbedBody key={`${name}:${info.revision}`} embed={embed} title={title} owner onAllow={() => setConsent(true)} />
            ) : (
              <TileError heading={t('This server does not show embeds')} details={[{ text: t('This tile would show {url}.', { url: embed.url }) }]} />
            )
          ) : site ? (
            server ? (
              <SiteBody key={`${name}:${view}:${info.revision}`} url={info.url} site={site} title={title} owner problems={[...problemsFor(board.problems, name), ...siteProblems(board.problems, site.name)]} />
            ) : (
              <TileError heading={t('This server does not show sites')} details={[{ text: t('This tile would show the site in sites/{name}/.', { name: site.name }) }]} />
            )
          ) : script ? (
            <ScriptBody status={info.refresh} />
          ) : currentFault ? (
            <FaultNotice
              message={currentFault}
              onReload={() => {
                setFault(null);
                setAttempt((n) => n + 1);
              }}
            />
          ) : yesCard ? (
            <TileRunCard client={client} runsAt={yesCard} widget={name} title={title} onNotNow={() => setNotNow(true)} />
          ) : setup && !setup.known ? null : setup?.card ? (
            <TileSetupCard setup={setup} name={name} manifest={info.manifest} client={client} online={reachable} onProjects={onProjects} runsAt={runsAt} />
          ) : info.people && info.people.answer === null ? (
            // The owner is asked like the others, before the tile learns anything of them.
            <PeopleStep title={title} owner={null} myName={client.getState().me?.name ?? null} info={info.people} onAnswer={(answer) => client.answerPeople(name, answer)} />
          ) : (
            <WidgetFrame
              // A frame belongs to one tile: its widget is part of its identity, so another widget,
              // even with the same document, never gets this frame's address, data or first message.
              // Whether it knows its people is part of its identity too.
              key={`${name}:${view}:${info.revision}:${attempt}:${info.people ? 'people' : ''}`}
              name={name}
              dataKey={name}
              url={info.url}
              view={zone === 'full' ? 'open' : 'cover'}
              title={title}
              tokens={tokens}
              source={client}
              write={(data, base, how) => client.putData(name, data, base, how)}
              viewer={board.mode === 'server' ? board.user : null}
              people={info.people !== undefined}
              asks={server ? frameAsks : undefined}
              onAsk={mayAsk ? (request, offered) => setAsking({ from: 'tile', request, offered }) : undefined}
              onGraph={
                hasGraph
                  ? (note) => {
                      setGraphAt(note);
                      setSheetGraph(true);
                    }
                  : undefined
              }
              openNote={openNote}
              covered={graph}
              // The owner's own widget: its writes need no gesture.
              writesNeedGesture={false}
              onOpen={opener}
              onEmpty={onEmpty}
              onExtent={zone === 'pinned' ? fit.report : undefined}
              onFileDrag={files?.over}
              onFault={(message) => setFault({ revision: info.revision, message })}
              onRuntimeError={(message, stack) => {
                client.reportWidgetError(name, message, stack);
                setRuntimeError({ revision: info.revision, message });
              }}
            />
          )}
          {graph && <TileGraph tile={name} at={graphAt} onClose={() => closeGraph(null)} onOpen={closeGraph} />}
      </div>
      <LineWords line={line} />
      {zone === 'pinned' && bodyFit === 'frame' && opener && <TileMore title={displayTitle} onOpen={opener} />}
      {folderCover?.foot}
      {consent && embed && <EmbedConsentDialog embed={embed} allow={(host) => client.allowEmbedHost(host)} onClose={() => setConsent(false)} />}
      {homeOpen && runsAt?.connectorId && (
        <TileRunDialog client={client} connectorId={runsAt.connectorId} connector={runsAt.connector} widget={name} title={title} onClose={() => setHomeOpen(false)} />
      )}
      {pushOpen && <PushAddressDialog name={name} title={title} client={client} onClose={() => setPushOpen(false)} />}
      {historyOpen && (
        <WidgetHistoryDialog name={name} title={title} client={client} online={reachable} onClose={() => setHistoryOpen(false)} onPush={hasOwnPage(info.manifest) ? () => setPushOpen(true) : undefined} contents={hasOwnPage(info.manifest)} />
      )}
      {jobsFrom && <JobsWindow anchor={jobsFrom} widget={name} title={title} client={client} online={reachable} onClose={() => setJobsFrom(null)} />}
      {knowsOpen && <KnowsWindow set={notesOfTile(board, name)} onClose={() => setKnowsOpen(false)} />}
      {updateOpen && <TileUpdateDialog client={client} widget={name} title={title} onClose={() => setUpdateOpen(false)} />}
      {scriptOpen && <ScriptDialog client={client} widget={name} title={title} onClose={() => setScriptOpen(false)} />}
    </article>
  );
}

/**
 * One line of a folder's cover that the page makes: the tile's own frame in its cover view, as low as
 * a line, to look at only. The line takes no pointer and no keyboard (`inert`), and the frame may not
 * write; a press on the line is the folder's. A tile that is no page of its own (an embed, a site,
 * one not shared with the person) shows nothing there, only its title above.
 */
export function TileLine({ name, board, tokens, client }: { name: string; board: BoardResponse; tokens: ThemeTokens; client: BoardClient }) {
  const info = board.widgets[name];
  const ref = parseWidgetRef(name);
  if (!info || !hasOwnPage(info.manifest) || (ref && !info.shared)) return null;
  const view = board.view ?? 'draft';
  return (
    <div className="folder-line-frame" inert>
      <WidgetFrame
        key={`${name}:${view}:${info.revision}`}
        name={ref ? ref.name : name}
        dataKey={name}
        url={info.url}
        view="cover"
        title={shownTitle(info.manifest)}
        tokens={tokens}
        source={client}
        write={null}
        viewer={board.mode === 'server' ? board.user : null}
        writesNeedGesture={false}
        onFault={() => {}}
        onRuntimeError={() => {}}
      />
    </div>
  );
}

/** Under a tile's bar while a change made in it waits, because the hub cannot be reached. */
function ChangesWait() {
  return (
    <p className="tile-needs-workspace" role="status" data-testid="tile-changes-wait">
      {t('Your changes are waiting for the network. Keep this page open.')}
    </p>
  );
}

interface SharedTileProps {
  /** The person's own board, where questions about the tile reach them and an editor may ask one. */
  client: BoardClient;
  /** `@owner/name`: the board entry and the data key. */
  dataKey: string;
  name: string;
  title: string;
  owner: AccountUser;
  /** The server it comes from, for a tile of somebody on another one. */
  server?: TileServer;
  revision: string;
  url: string;
  tokens: ThemeTokens;
  source: DataSource;
  zone: Zone;
  /** At rest: opens its sheet; none in the sheet. */
  onOpen?: () => void;
  /** In its sheet: closes it. */
  onClose?: () => void;
  /** In its sheet: the id of its title, which names the sheet. */
  titleId?: string;
  /** An embed: its address, which its owner allowed. */
  embed?: EmbedInfo;
  /** A site of its owner's, at its public address. */
  site?: SiteInfo;
  /** "Put on my board" or "On your board", in the title bar. */
  place?: React.ReactNode;
  /** What the user may do with its data; view when left out. */
  access?: ShareAccess;
  /** Stores data for an editor; left out, the widget is read-only. */
  write?: (data: unknown, base?: string | null, how?: WriteHow) => Promise<string>;
  /** A change made in it waits, because the hub cannot be reached. */
  changesWait?: boolean;
  /** The user looking, so that the widget can be told whether a change was theirs. */
  viewer?: string | null;
  /** The tile knows its people and the user is one of them; until they answered, the step that asks them. */
  people?: TilePeople;
  onPeopleAnswer?: (answer: 'yes' | 'no') => Promise<void>;
  /** The name the user chose, which that step says the tile would be given. */
  myName?: string | null;
  /** The widget's own title for that step. */
  peopleTitle?: string;
  /** The cover of a folder: its bar names the folder and opens it. */
  folderCover?: FolderCoverOf;
  /** Where it stands on the person's board, in its menu. */
  places?: readonly TileMenuEntry[];
  /** The person's switch that sends its lines in Today to their phone too. */
  phone?: TilePhone;
  /** The person's switch for the line that says what others changed. */
  news?: TileSwitch;
  /** At rest: opens it as large as the window. */
  onFull?: () => void;
  /** In its sheet: its size, as large as the window or not. */
  full?: SheetFull;
  /** On the person's board or a folder's page: its collapse to its bar. */
  collapse?: TileCollapse;
  /** One line of the list, with the page's words for it (TileProps). */
  line?: string;
}

/**
 * Someone else's widget, always with the owner's name in the title bar, which the shell draws
 * outside the widget's frame, so the widget can neither hide nor imitate it.
 * Read-only, unless its owner lets the user edit its data: the title bar then says so,
 * and the frame gets `readOnly: false`. A change of access gives the widget a fresh frame, so an
 * open frame never keeps a right that has ended (the hub refuses its writes anyway).
 */
export function SharedTile({
  client,
  dataKey,
  name,
  title,
  owner,
  server,
  revision,
  url,
  tokens,
  source,
  zone,
  onOpen,
  onClose,
  titleId,
  embed,
  site,
  place,
  access = 'view',
  write,
  changesWait = false,
  viewer = null,
  folderCover,
  places = [],
  phone,
  news,
  onFull,
  full,
  people,
  onPeopleAnswer,
  myName = null,
  peopleTitle,
  collapse,
  line,
}: SharedTileProps) {
  const editable = access === 'edit' && write !== undefined && !embed && !site;
  const [fault, setFault] = useState<{ revision: string; message: string } | null>(null);
  const [runtimeError, setRuntimeError] = useState<{ revision: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const currentFault = fault?.revision === revision ? fault.message : null;
  const currentError = runtimeError?.revision === revision ? runtimeError.message : null;
  // Its page is shown, with no step in its place that asks the person.
  const framed = !embed && !site && currentFault === null && !(people && people.answer === null && onPeopleAnswer);
  // Somebody who may change it asks its owner, and those the tile names to them.
  const mayAsk = !wall && access === 'edit' && client.getState().actor === null;
  const [asking, setAsking] = useState<AskStart | null>(null);
  const asks = useAsks(client, dataKey);
  const prepared = usePreparedAsks(client, dataKey).length > 0;
  const frameAsks = useFrameAsks(asks, mayAsk);
  // While its changes or a question wait it says so under its bar: not collapsed by itself (as in OwnTile).
  const { quiet, onEmpty } = useSelfCollapse(viewer ?? '', dataKey, collapse, framed && !changesWait && (wall || !(prepared || asks.some(waitsForMe))));
  const collapsed = collapse?.collapsed === true;
  // In the phone's column (OwnTile says how).
  const bodyFit: BodyFit = embed || site ? 'full' : framed ? 'frame' : 'card';
  const fit = useFit(viewer ?? '', dataKey, zone !== 'pinned' || bodyFit !== 'frame' ? null : line === undefined ? 'band' : 'line');
  const article = useRef<HTMLElement>(null);
  useLooked(client, dataKey, article, { shown: framed && !collapsed && line === undefined && zone !== 'shared' && tellsNews(client.getState().board, dataKey), opened: zone === 'full' });
  // Of the person's theme only what the hub put into its document (themeForAnotherAccount), also
  // when the look changes: the rest would tell its owner who looks.
  const frameTokens = useMemo(() => tokensForAnotherAccount(tokens), [tokens]);

  return (
    <article
      ref={article}
      className="tile tile-shared"
      data-widget={dataKey}
      data-zone={zone}
      data-state={currentFault ? 'error' : 'ok'}
      data-owner={owner.handle}
      data-access={editable ? 'edit' : 'view'}
      data-collapsed={collapsed ? '' : undefined}
      data-line={line === undefined ? undefined : ''}
      aria-label={
        editable
          ? t('{title}, shared by {name} (@{handle}). You can tick and add', { title, name: owner.name, handle: owner.handle })
          : t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.handle })
      }
    >
      <TileBar
        title={folderCover?.name ?? title}
        hint={ownerSentence(owner, editable)}
        error={currentError}
        mark={folderCover?.wrong === true}
        owner={owner}
        editable={editable}
        viewOnly={!editable && !embed && !site}
        onOpen={onOpen}
        onClose={onClose}
        titleId={titleId}
        folder={folderCover !== undefined}
        onFull={onFull}
        full={full}
        collapse={collapse}
        quiet={quiet}
        menu={folderCover ? folderCover.menu : <TileMenu title={title} site={site?.public ?? undefined} onAsk={mayAsk ? () => setAsking({ from: 'menu' }) : undefined} phone={phone} news={news} places={places} />}
      >
        {server && <UnprovenMark server={server} />}
        {embed && <EmbedNote embed={embed} />}
        {place}
      </TileBar>
      {changesWait && <ChangesWait />}
      {!wall && <TileAsks client={client} dataKey={dataKey} title={title} asking={asking} onAsking={setAsking} />}
      {folderCover ? folderCover.news : zone === 'pinned' && <TileNewsLine client={client} dataKey={dataKey} title={title} onOpen={onOpen} />}
      <div className="tile-body" ref={fit.ref} data-fit={zone === 'pinned' ? bodyFit : undefined} inert={collapsed}>
          {embed ? (
            <EmbedBody key={`${dataKey}:${revision}`} embed={embed} title={t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.handle })} owner={false} />
          ) : site ? (
            <SiteBody key={`${dataKey}:${revision}`} url={url} site={site} title={t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.handle })} owner={false} />
          ) : currentFault ? (
            <FaultNotice
              message={currentFault}
              onReload={() => {
                setFault(null);
                setAttempt((n) => n + 1);
              }}
            />
          ) : people && people.answer === null && onPeopleAnswer ? (
            // Asked once, before the tile learns anything of the user.
            <PeopleStep title={peopleTitle ?? title} owner={owner} myName={myName} info={people} onAnswer={onPeopleAnswer} />
          ) : (
            <WidgetFrame
              // Its widget (owner and name) is part of the frame's identity, as for one's own,
              // and whether it knows its people.
              key={`${dataKey}:${revision}:${attempt}:${editable ? 'edit' : 'view'}:${people && onPeopleAnswer ? 'people' : ''}`}
              name={name}
              dataKey={dataKey}
              url={url}
              view={zone === 'full' ? 'open' : 'cover'}
              title={t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.handle })}
              tokens={frameTokens}
              source={source}
              // Another account's widget: in use only after a press on its tile.
              foreign
              write={editable ? write : null}
              viewer={viewer}
              people={people !== undefined && onPeopleAnswer !== undefined}
              asks={frameAsks}
              onAsk={mayAsk ? (request, offered) => setAsking({ from: 'tile', request, offered }) : undefined}
              // Someone else's widget that the person may edit.
              writesNeedGesture
              onOpen={onOpen}
              onEmpty={onEmpty}
              onExtent={zone === 'pinned' ? fit.report : undefined}
              onFault={(message) => setFault({ revision, message })}
              onRuntimeError={(message) => setRuntimeError({ revision, message })}
            />
          )}
      </div>
      <LineWords line={line} />
      {zone === 'pinned' && bodyFit === 'frame' && onOpen && <TileMore title={folderCover?.name ?? title} onOpen={onOpen} />}
      {folderCover?.foot}
    </article>
  );
}

/**
 * A reference whose widget is not shared with the user: never shared, unshared, or gone. A tile the
 * board showed before is told by its last title and who shared it; one it never showed without its
 * reference, which is a name for machines.
 */
function NotSharedTile({
  reference,
  ended,
  zone,
  onOpen,
  onClose,
  titleId,
  folderCover,
  places = [],
  collapse,
  line,
  takeOff,
}: {
  reference: string;
  ended?: EndedShare;
  zone: Zone;
  onOpen?: () => void;
  onClose?: () => void;
  titleId?: string;
  folderCover?: FolderCoverOf;
  places?: readonly TileMenuEntry[];
  collapse?: TileCollapse;
  line?: string;
  /** Takes it off the person's board, where it stands on it; not possible while the workspace is away. */
  takeOff?: { run: () => Promise<void>; possible: boolean };
}) {
  const collapsed = collapse?.collapsed === true;
  const [busy, setBusy] = useState(false);
  const title = folderCover?.name ?? (ended ? endedTitle(ended) : t('Not shared with you'));
  return (
    <article
      className="tile tile-unshared"
      data-widget={reference}
      data-zone={zone}
      data-state="not-shared"
      data-collapsed={collapsed ? '' : undefined}
      data-line={line === undefined ? undefined : ''}
      aria-label={ended ? endedSentence(ended) : t('Not shared with you')}
    >
      <TileBar
        title={title}
        onOpen={onOpen}
        onClose={onClose}
        titleId={titleId}
        folder={folderCover !== undefined}
        collapse={collapse}
        menu={folderCover ? folderCover.menu : <TileMenu title={title} places={places} />}
      />
      {folderCover?.news}
      <div className="tile-body" data-fit={zone === 'pinned' ? 'card' : undefined} inert={collapsed}>
          <div className="tile-notice" role="status">
            <span className="tile-notice-icon">
              <LockIcon size={15} />
            </span>
            <p className="tile-notice-heading">{ended ? endedSentence(ended) : t('This tile is not shared with you')}</p>
            <p className="tile-notice-text">{ended ? endedText(ended) : t('Somebody else’s tile stood here. They may have stopped sharing it.')}</p>
            {takeOff && (
              <button
                type="button"
                className="button"
                disabled={busy || !takeOff.possible}
                title={takeOff.possible ? undefined : t('Your AI is offline, so your board cannot change now')}
                onClick={() => {
                  setBusy(true);
                  // The board says itself when it could not be written.
                  void takeOff.run().catch(() => {}).finally(() => setBusy(false));
                }}
              >
                {busy && <SpinnerIcon size={13} />}
                {t('Take it off my board')}
              </button>
            )}
          </div>
      </div>
      <LineWords line={line} />
      {folderCover?.foot}
    </article>
  );
}

function TileBar({
  title,
  hint,
  error,
  mark,
  owner,
  editable = false,
  viewOnly = false,
  onOpen,
  onClose,
  titleId,
  folder = false,
  onFull,
  full,
  collapse,
  quiet = false,
  menu,
  children,
}: {
  title: string;
  /** The title's tooltip: what the bar shows only on hover or focus, such as how current the tile is. */
  hint?: string;
  /** Someone else's tile: the error its script ran into, as its mark's tooltip. */
  error?: string | null;
  /** One of the person's own tiles, or a folder's tile, has something wrong: its one mark; the notices say what. */
  mark?: boolean;
  owner?: AccountUser;
  /** Someone else's widget whose data the user may change. */
  editable?: boolean;
  /** Someone else's widget that the user may only look at: said in words, all the time. */
  viewOnly?: boolean;
  /** At rest: the title is a button that opens the tile. */
  onOpen?: () => void;
  /** In the sheet: the way out, a back arrow before the title where the sheet is the whole screen, else a close button at the end. */
  onClose?: () => void;
  /** In the sheet: the title's id, which names the sheet. */
  titleId?: string;
  /** The cover of a folder: the title is the folder's name, after the folder's sign. */
  folder?: boolean;
  /** At rest: opens the tile as large as the window, beside its menu, on hover and focus. */
  onFull?: () => void;
  /** In the sheet: whether it is as large as the window, and the button that changes that, before the close button. */
  full?: SheetFull;
  /** At rest on the board or a folder's page: the arrow that collapses it to this bar and opens it again, at the bar's end. */
  collapse?: TileCollapse;
  /** Its page says it has nothing to show: collapsed, the bar says "Nothing yet" after the title, so it differs from one the person collapsed. */
  quiet?: boolean;
  /** The tile's three dots and their menu, after full screen, before the arrow. */
  menu?: React.ReactNode;
  /** Its marks: what it shows, who sees it, how current it is. */
  children?: React.ReactNode;
}) {
  return (
    <header className="tile-bar">
      {onClose && (
        <button type="button" className="tile-action tile-sheet-back" aria-label={t('Close {title}', { title })} title={t('Close')} onClick={onClose}>
          <BackIcon size={16} />
        </button>
      )}
      {onOpen ? (
        <button type="button" className="tile-title tile-title-button" aria-label={t('Open {title}', { title })} title={hint || undefined} onClick={onOpen}>
          {folder && <FolderIcon size={14} />}
          {title}
        </button>
      ) : onClose ? (
        <h2 className="tile-title" id={titleId} title={hint || undefined}>
          {title}
        </h2>
      ) : (
        <h3 className="tile-title" title={hint || undefined}>
          {title}
        </h3>
      )}
      {collapse?.collapsed && quiet && <span className="tile-quiet-note">{t('Nothing yet')}</span>}
      {error && (
        <span className="tile-alert" role="img" aria-label={t('Error: {error}', { error })} title={error}>
          <AlertIcon size={14} />
        </span>
      )}
      {mark && !wall && (
        <span className="tile-alert tile-mark" role="img" aria-label={t('Something is wrong with {title}. The notifications say what.', { title })} title={t('Something is wrong. The notifications say what.')}>
          <AlertIcon size={14} />
        </span>
      )}
      {owner && <OwnerMark owner={owner} editable={editable} />}
      {viewOnly && <span className="tile-view-only">{t('View only')}</span>}
      {children}
      {/* On a wall (wall.ts) only the way out of an opened tile: the rest is for the board's owner, not for passers-by. */}
      {(onClose || (!wall && (onFull || menu || full))) && (
        // The buttons that show under the pointer and on keyboard focus; at rest they take no room (styles.css).
        <span className="tile-actions">
          {!wall && onFull && (
            <button type="button" className="tile-action tile-full-open" aria-label={t('Open {title} in full screen', { title })} title={t('Full screen')} onClick={onFull}>
              <ExpandIcon size={14} />
            </button>
          )}
          {!wall && menu}
          {!wall && full && (
            <button
              type="button"
              className="tile-action tile-sheet-full"
              aria-label={full.on ? t('Leave full screen') : t('Full screen')}
              title={full.on ? t('Leave full screen') : t('Full screen')}
              aria-pressed={full.on}
              onClick={full.toggle}
            >
              {full.on ? <ShrinkIcon size={14} /> : <ExpandIcon size={14} />}
            </button>
          )}
          {onClose && (
            <button type="button" className="tile-action tile-sheet-close" aria-label={t('Close {title}', { title })} title={t('Close')} onClick={onClose}>
              <CloseIcon size={14} />
            </button>
          )}
        </span>
      )}
      {!wall && collapse && (
        // Last, at the bar's end: there at rest on a collapsed tile, and in the same place under the pointer.
        <button
          type="button"
          className="tile-action tile-collapse"
          aria-label={collapse.collapsed ? t('Expand {title}', { title }) : t('Collapse {title}', { title })}
          aria-expanded={!collapse.collapsed}
          title={collapse.disabled ? t('Your AI is offline, so this cannot be changed now') : collapse.collapsed ? t('Expand') : t('Collapse')}
          disabled={collapse.disabled}
          onClick={collapse.onToggle}
        >
          <ChevronIcon size={14} />
        </button>
      )}
    </header>
  );
}

/** Who shares someone else's tile with the user, and whether they may change its data. */
function ownerSentence(owner: AccountUser, editable: boolean): string {
  return editable
    ? t('Shared with you by {name} (@{handle}). You can change its data.', { name: owner.name, handle: owner.handle })
    : t('Shared with you by {name} (@{handle}). Read-only.', { name: owner.name, handle: owner.handle });
}

/**
 * Someone else's tile: their initials at rest, drawn by the shell outside the frame, so that the tile
 * can neither hide nor imitate them. Display names are not unique, so on hover and on focus within the
 * tile the name and the whole handle show beside them (styles.css); the tooltip and the tile's name for
 * screen readers say both all the time.
 */
function OwnerMark({ owner, editable = false }: { owner: AccountUser; editable?: boolean }) {
  return (
    <span className="tile-owner" title={ownerSentence(owner, editable)}>
      <span className="avatar avatar-xs" aria-hidden="true">
        {initials(owner.name)}
      </span>
      <span className="tile-owner-name">{owner.name}</span>
      <span className={isFarOwner(owner.handle) ? 'tile-owner-handle far-address' : 'tile-owner-handle'}>@{owner.handle}</span>
    </span>
  );
}

function FaultNotice({ message, onReload }: { message: string; onReload: () => void }) {
  return (
    <TileError
      heading={t('This tile stopped')}
      details={[{ text: message }]}
      action={
        <button type="button" className="button" onClick={onReload}>
          <ReloadIcon size={14} /> {t('Reload')}
        </button>
      }
    />
  );
}

interface TileErrorProps {
  heading: string;
  details: { text: string; file?: string }[];
  action?: React.ReactNode;
  /** Its mark: an alert by default. */
  icon?: React.ReactNode;
}

function TileError({ heading, details, action, icon = <AlertIcon size={16} /> }: TileErrorProps) {
  return (
    <div className="tile-error" role="alert">
      <span className="tile-error-icon">{icon}</span>
      <p className="tile-error-heading">{heading}</p>
      <ul className="tile-error-list">
        {details.map((d, i) => (
          <li key={i}>
            {d.file && <code>{d.file}</code>} {d.text}
          </li>
        ))}
      </ul>
      {action}
    </div>
  );
}

// --- the audience badge (server mode) -------------------------------------------------------

/** Nobody on this server but its owner. */
const NOBODY: Audience = { lists: [], instance: false, public: null, page: false };

/** Who of an audience may change the widget's data: people, list names, and "everyone on this server". */
function audienceEditors(audience: Audience): string[] {
  const editors = [...(audience.persons ?? []), ...audience.lists].filter((one) => one.access === 'edit').map((one) => one.name);
  if (audience.instance === 'edit') editors.push(t('everyone on this server'));
  return editors;
}

/** "Family can tick and add." or "Family and Friends can tick and add."; empty when nobody can. */
function editorsSentence(audience: Audience): string {
  const editors = audienceEditors(audience);
  if (editors.length === 0) return '';
  const who = joinAnd(editors);
  return t('{who} can tick and add.', { who: `${who.charAt(0).toUpperCase()}${who.slice(1)}` });
}

/** Whether anybody else sees one of the user's own tiles, or was offered it. */
function isShared(audience: Audience = NOBODY, away: readonly GivenAway[]): boolean {
  return Boolean(audience.persons?.length || audience.lists.length > 0 || audience.instance || audience.public !== null || audience.page || away.length > 0);
}

/** "Shared with Theo Example, Family, everyone on this server and anyone with the link." */
export function audienceSentence(audience: Audience = NOBODY, away: readonly GivenAway[] = []): string {
  const parts = [...[...(audience.persons ?? []), ...audience.lists].map((one) => one.name), ...away.map(farPerson)];
  // After "Shared with": German wants these in the dative.
  if (audience.instance) parts.push(t('everyone on this server#shared with'));
  if (audience.page) parts.push(t('everyone who opens your page'));
  if (audience.public) parts.push(t('anyone with the public link'));
  if (parts.length === 0) return t('Only you can see this tile.');
  return t('Shared with {list}.', { list: joinAnd(parts) });
}

/** Who sees one of the user's own tiles, and who of them may change its data. */
function audienceTitle(audience: Audience = NOBODY, away: readonly GivenAway[]): string {
  return [audienceSentence(audience, away), editorsSentence(audience)].filter(Boolean).join(' ');
}

/**
 * One of the user's own tiles is shared: one small glyph in its bar, the widest audience deciding
 * which (a link anyone can pass on, the page, everyone here, people and lists). Who sees it is in its name and
 * tooltip, and in the tile's menu, where Share changes it.
 */
function AudienceBadge({ audience = NOBODY, away }: { audience?: Audience; away: readonly GivenAway[] }) {
  const Icon = audience.public ? LinkIcon : audience.page ? PageIcon : audience.instance ? GlobeIcon : UsersIcon;
  const sentence = audienceTitle(audience, away);
  return (
    <span className="share-badge" role="img" data-public={audience.public || audience.page ? '' : undefined} aria-label={sentence} title={sentence}>
      <Icon size={13} />
    </span>
  );
}

// --- refresh scripts (server mode) -----------------------------------------------------------

type RefreshState = 'pending' | 'failing' | 'ok' | 'never';

function refreshState(status: RefreshStatus, trigger: TriggerState | undefined): RefreshState {
  if (trigger?.status === 'pending') return 'pending';
  if (status.ok === false) return 'failing';
  return status.ok === true ? 'ok' : 'never';
}

/** A refresh the person starts, from the tile's menu. */
function useRefreshRun(name: string, client: BoardClient) {
  const [sending, setSending] = useState(false);
  const run = async () => {
    setSending(true);
    try {
      await client.refreshWidget(name);
    } catch (error) {
      client.noteRefreshFailure(
        name,
        error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? t('Your AI is offline, so the script cannot run now.') : errorSentence(error),
      );
    } finally {
      setSending(false);
    }
  };
  return { sending, run };
}

interface RefreshView {
  state: RefreshState;
  busy: boolean;
  /** A refresh sent while the workspace wakes waits for it. */
  waiting: boolean;
  /** "Updated 5 minutes ago", "Refresh failed"; "Not refreshed yet" where only a key is missing, which the tile's strip asks for. */
  label: string;
  details: string[];
}

function refreshView(status: RefreshStatus, trigger: TriggerState | undefined, sending: boolean, waking: boolean, now: number): RefreshView {
  const state = refreshState(status, trigger);
  const busy = state === 'pending' || sending;
  const last = status.lastSuccess ?? status.lastRun;
  let label: string;
  if (sending && waking) label = waitingWord();
  else if (busy) label = t('Refreshing…');
  else if (state === 'failing' && !status.missingSecrets?.length) label = t('Refresh failed');
  else if (last && (state === 'ok' || status.lastSuccess)) label = t('Updated {when}', { when: relativeTime(last, now) });
  else label = t('Not refreshed yet');
  const details = [
    status.lastRun &&
      (status.ok === false ? t('Last run {time} (failed)', { time: fullTime(status.lastRun) }) : t('Last run {time}', { time: fullTime(status.lastRun) })),
    status.lastSuccess && status.lastSuccess !== status.lastRun && t('Last success {time}', { time: fullTime(status.lastSuccess) }),
    status.nextRun && t('Next run {when}', { when: relativeTime(status.nextRun, now) }),
  ].filter((line): line is string => Boolean(line));
  return { state, busy, waiting: sending && waking, label, details };
}

/**
 * A refresh window, in the tile's menu and its status's tooltip: its hours, that the workspace stays
 * awake through them (not at a connector, which never sleeps), and that its script ended it today.
 */
function windowLine(window: RefreshWindow, ended: string | undefined, atConnector: boolean, now: number): string {
  const n = Number(/^(\d+)m$/.exec(window.every)?.[1] ?? 0);
  const hours = atConnector
    ? t('Every {n} minutes from {from} to {until}', { n, from: window.from, until: window.until })
    : t('Every {n} minutes from {from} to {until}: your AI stays awake then', { n, from: window.from, until: window.until });
  const endedAt = ended ? Date.parse(ended) : NaN;
  if (!Number.isFinite(endedAt) || new Date(endedAt).toDateString() !== new Date(now).toDateString()) return hours;
  return `${hours}. ${t('Done for today: its script found what it waited for at {time}.', { time: formatDate(endedAt, { timeStyle: 'short' }) })}`;
}

/**
 * "Updated 5 minutes ago" or "Refresh failed": the words show on hover and on focus within the tile;
 * at rest only a refresh that runs shows, as its spinner (styles.css). A failure is the tile's one mark;
 * running it now is in the tile's menu.
 */
function RefreshStatus({ view }: { view: RefreshView }) {
  return (
    <span className="tile-refresh" data-state={view.busy ? 'pending' : view.state} data-waiting={view.waiting ? '' : undefined} title={view.details.join('\n') || undefined}>
      {view.busy && <SpinnerIcon size={12} />}
      <span className="tile-refresh-label">{view.label}</span>
    </span>
  );
}

/** A run of a tile's routine the person starts, from the tile's menu. */
function useRoutineRun(onError: (message: string | null) => void) {
  const [sending, setSending] = useState(false);
  const run = async (id: string) => {
    setSending(true);
    onError(null);
    try {
      await ask('POST /api/routines/{id}/run', { id });
    } catch (error) {
      onError(
        error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error)
          ? t('Your AI is offline, so the routine cannot run now.')
          : error instanceof HubError && error.code === 'routine_running'
            ? t('A routine is running already. Try again when it is done.')
            : errorSentence(error),
      );
    } finally {
      setSending(false);
    }
  };
  return { sending, run };
}

interface RoutineView {
  running: boolean;
  /** An agent made or changed it, and it waits for the user. */
  waiting: boolean;
  failed: boolean;
  /** It came due behind another routine's run and waits for its turn. */
  turn: boolean;
  /** A run sent while the workspace wakes waits for it. */
  wakes: boolean;
  label: string;
  details: string[];
}

function routineView(routine: WidgetRoutine, sending: boolean, waking: boolean, now: number): RoutineView {
  const last = routine.lastRun;
  const running = sending || (last !== null && last.ok === null && !last.skipped);
  const when = last ? relativeTime(last.at, now) : null;
  const failed = last !== null && last.ok === false;
  const waiting = !routine.approved;
  const name = routine.title;
  const turn = !running && !waiting && Boolean(routine.waitingSince);
  const label = running
    ? waking
      ? waitingWord()
      : t('Running…')
    : turn
      ? t('{name} waits for its turn', { name })
      : when
        ? t('Kept current by {name}, {when}', { name, when })
        : t('Kept current by {name}', { name });
  const lastRun = (at: string) =>
    !failed
      ? t('Last run {time}', { time: fullTime(at) })
      : // Why it failed: the hub's or the runner's sentence, in the page's language.
        last?.message
        ? t('Last run {time} ({message})', { time: fullTime(at), message: saidText(last.message, last.messageSaid) })
        : t('Last run {time} (failed)', { time: fullTime(at) });
  const details = [
    t('The routine “{name}” keeps this tile current.', { name }),
    last && lastRun(last.at),
    routine.enabled && routine.nextRun ? t('Next run {when}', { when: relativeTime(routine.nextRun, now) }) : t('It is off: it runs only when you run it.'),
  ].filter((line): line is string => Boolean(line));
  return { running, waiting, failed, turn, wakes: running && waking, label, details };
}

/**
 * "Kept current by Morning, 5 minutes ago": the words show on hover and on focus within the tile; at
 * rest only a run that goes shows, as its spinner (styles.css). A run that failed is the tile's one
 * mark; running it now is in the tile's menu. A routine that waits for the person's yes keeps nothing
 * current yet and shows nothing: the notices say it waits.
 */
function RoutineStatus({ view }: { view: RoutineView }) {
  return (
    <span
      className="tile-refresh tile-routine"
      data-state={view.running || view.turn ? 'pending' : view.failed ? 'failing' : 'ok'}
      data-waiting={view.wakes ? '' : undefined}
      title={view.details.join('\n')}
    >
      {view.running ? <SpinnerIcon size={12} /> : <ClockIcon size={11} />}
      <span className="tile-refresh-label">{view.label}</span>
    </span>
  );
}

/**
 * The one strip of a tile's refresh, in the page's words, with one button: that it needs a key its last
 * run missed (its name in the tooltip) and Enter it, else that it failed or did not run and Details,
 * which opens the notices, where the script's or the runner's own words are (the tile's menu has the
 * script's too). While a run goes on because the person entered a key, only "Trying again…". In a narrow
 * tile the sentence wraps; in the narrowest the strip is its mark and its button (styles.css). On a wall
 * (wall.ts) it says so without the button: neither the settings nor the notices are there.
 */
function RefreshProblem({ title, strip, onSecrets, client }: { title: string; strip: RefreshStrip; onSecrets?: () => void; client: BoardClient }) {
  if (strip.kind === 'retrying') {
    const sentence = t('Trying again…');
    return (
      <div className="tile-refresh-error tile-retrying" role="status" title={sentence}>
        <SpinnerIcon size={12} />
        <p>{sentence}</p>
      </div>
    );
  }
  if (strip.kind === 'secrets') {
    const n = strip.names.length;
    const sentence = t('{title} needs a key to load its data.|{title} needs {n} keys to load its data.', { title, n });
    return (
      <div className="tile-refresh-error tile-missing-secrets" role="note" title={t('Not entered yet: {list}', { list: joinAnd(strip.names) })}>
        <KeyIcon size={12} />
        <p>{sentence}</p>
        {onSecrets && !wall && (
          <button type="button" className="button button-small" onClick={onSecrets}>
            {t('Enter key')}
          </button>
        )}
      </div>
    );
  }
  const sentence = strip.kind === 'failed' ? t('The last refresh failed.') : t('The refresh did not run.');
  return (
    <div className="tile-refresh-error" role="note" title={sentence}>
      <AlertIcon size={12} />
      <p>{sentence}</p>
      {!wall && (
        <button type="button" className="button button-small" onClick={() => client.openNotices()}>
          {t('Details')}
        </button>
      )}
    </div>
  );
}
