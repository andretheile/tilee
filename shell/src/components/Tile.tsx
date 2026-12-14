import { useEffect, useState } from 'react';
import {
  parseWidgetRef,
  type AccountUser,
  type Audience,
  type BoardResponse,
  type EmbedInfo,
  type Problem,
  type SiteInfo,
  type RefreshStatus,
  type ShareAccess,
  type ThemeTokens,
  type TilePeople,
  type WidgetRoutine,
} from '@tilee/hub/shared';
import { canReach, errorSentence, HubError, isWaking, notWoken, type BoardClient, type DataSource, type TriggerState } from '../client.ts';
import { fullTime, relativeTime, useNoHover, useNow } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { initials } from './people.ts';
import {
  AlertIcon,
  BackIcon,
  ClockIcon,
  CloseIcon,
  FolderIcon,
  GlobeIcon,
  KeyIcon,
  LinkIcon,
  LockIcon,
  PageIcon,
  RefreshIcon,
  ReloadIcon,
  ExpandIcon,
  SearchIcon,
  ShareIcon,
  ShrinkIcon,
  SpinnerIcon,
  UsersIcon,
} from './icons.tsx';
import { ConnectButton } from './Connect.tsx';
import { JobsButton, JobStrip } from './Jobs.tsx';
import { EmbedBody, EmbedConsentDialog, EmbedNote } from './Embed.tsx';
import { SiteBody, SiteOpenLink, siteProblems } from './Site.tsx';
import { PushAddressDialog, TileMenu, type TileMenuEntry } from './PushAddress.tsx';
import { WidgetFrame } from './WidgetFrame.tsx';
import { saidText } from '../i18n/said.ts';
import { WidgetHistoryDialog } from './WidgetHistory.tsx';
import { waitingWord } from './Waking.tsx';
import { OfferDialog } from './Offer.tsx';
import { TileUpdateDialog } from './TileUpdate.tsx';
import { PeopleStep } from './People.tsx';
import { TileSetupCard, useTileSetup } from './TileSetup.tsx';
import { tileRunLine, TileRunCard, TileRunDialog, waitsForYes } from './TileRun.tsx';
import { settingsPlace } from '../settings-place.ts';
import { openTile } from '../sheet.ts';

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
  /** Server mode, the user's own widgets: opens the share dialog. */
  onShare?: (name: string) => void;
  /** Server mode: opens the settings at Secrets, for a widget whose script misses one. */
  onSecrets?: () => void;
  /** Server mode: opens the settings at Projects, for a tile whose project is not there or failed. */
  onProjects?: () => void;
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
  /** Where it stands, in its menu: into a folder, out of one, its folder's cover (wherever the board can be arranged). */
  places?: readonly TileMenuEntry[];
  /** In its sheet: its size, as large as the window or not. */
  full?: SheetFull;
}

/** An opened tile's size: as large as the window or not, and the change of it. */
export interface SheetFull {
  on: boolean;
  toggle: () => void;
}

/**
 * A folder whose cover is one of its tiles: its name, how it opens, the line that names its tiles,
 * and its one mark when another of its tiles has something wrong.
 */
export interface FolderCoverOf {
  name: string;
  open: () => void;
  foot: React.ReactNode;
  wrong?: boolean;
}

/**
 * Whether one of the person's own tiles has something wrong, as its one mark says: its frame stopped
 * or threw (`trouble`), its refresh failed or misses a secret, its routine failed, or a file of it has
 * a problem. The cover of a folder carries the mark when any of its tiles has it.
 */
export function tileWrong(board: BoardResponse, name: string, triggers: readonly TriggerState[], trouble: Readonly<Record<string, unknown>>): boolean {
  const info = board.widgets[name];
  if (!info || parseWidgetRef(name)) return false;
  const refreshTrigger = triggers.filter((t) => t.type === 'refresh' && t.widget === name).at(-1);
  return (
    trouble[name] !== undefined ||
    (!info.routine && info.refresh !== undefined && (info.refresh.ok === false || (info.refresh.missingSecrets?.length ?? 0) > 0 || refreshTrigger?.status === 'failed')) ||
    info.routine?.lastRun?.ok === false ||
    problemsFor(board.problems, name).length > 0
  );
}

/** "A", "A and B", "A, B and C": names joined as a sentence says them. */
export function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return t('{items} and {last}', { items: items.slice(0, -1).join(', '), last: items.at(-1) ?? '' });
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
  const { name, board, tokens, client, zone, onClose, titleId, folder = null, folderCover, places, full } = props;
  const ref = parseWidgetRef(name);
  if (!ref) return <OwnTile {...props} />;
  const info = board.widgets[name];
  const opener = folderCover?.open ?? (zone === 'full' ? undefined : () => openTile(name, 'board', folder));
  const fuller = folderCover || zone === 'full' ? undefined : () => openTile(name, 'board', folder, true);
  if (!info?.shared) {
    return <NotSharedTile reference={name} onOpen={opener} onClose={onClose} titleId={titleId} folderCover={folderCover} zone={zone} places={places} />;
  }
  return (
    <SharedTile
      dataKey={name}
      name={ref.name}
      title={info.manifest.title}
      owner={info.shared.owner}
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
      write={info.shared.access === 'edit' ? (data, base) => client.putData(name, data, base) : undefined}
      people={info.people}
      onPeopleAnswer={(answer) => client.answerPeople(name, answer)}
      myName={client.getState().me?.name ?? null}
      folderCover={folderCover}
      places={places}
      onMark={() => client.openNotices()}
      onFull={fuller}
      full={full}
    />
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
}: TileProps) {
  const info = board.widgets[name];
  const [pushOpen, setPushOpen] = useState(false);
  // The widget's own history, from the tile's menu.
  const [historyOpen, setHistoryOpen] = useState(false);
  // Offering it to the gallery, from the tile's menu.
  const [offerOpen, setOfferOpen] = useState(false);
  // Updating it to the newest version of what it was taken from, from the tile's menu.
  const [updateOpen, setUpdateOpen] = useState(false);
  const [fault, setFault] = useState<{ revision: string; message: string } | null>(null);
  const [runtimeError, setRuntimeError] = useState<{ revision: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [routineError, setRoutineError] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  // A tile that runs at the connector: the person chose to see it before saying yes, or opened the
  // yes from the tile's menu.
  const [notNow, setNotNow] = useState(false);
  const [homeOpen, setHomeOpen] = useState(false);
  const refreshRun = useRefreshRun(name, client);
  const routineRun = useRoutineRun(client, setRoutineError);
  const now = useNow();
  const view = board.view ?? 'draft';
  // Where its script runs at the person's connector: the owner's draft board.
  const runsAt = info && board.mode === 'server' && view === 'draft' ? info.runsAt : undefined;
  // The set-up card shows where the tile's connect script, jobs and secrets can be started today:
  // the owner's draft board, for a tile with a page of its own.
  const setup = useTileSetup({
    client,
    name,
    steps: info && board.mode === 'server' && view === 'draft' && !info.embed && info.manifest.kind !== 'site' ? info.manifest.setup : undefined,
    handle: board.user ?? '',
    runsAt,
  });
  // What went wrong in its frame, for the notices, which list it among the problems while it lasts.
  const stopped = info && fault?.revision === info.revision ? fault.message : null;
  const threw = info && runtimeError?.revision === info.revision ? runtimeError.message : null;
  useEffect(() => {
    client.noteTileTrouble(name, stopped !== null ? { stopped: true, message: stopped } : threw !== null ? { stopped: false, message: threw } : null);
  }, [client, name, stopped, threw]);
  useEffect(() => () => client.noteTileTrouble(name, null), [client, name]);
  // At rest its title opens it, over the board or its folder; a folder's cover opens the folder.
  const opener = folderCover?.open ?? (zone === 'full' ? undefined : () => openTile(name, 'board', folder));
  // At rest it opens as large as the window too; a folder's cover opens the folder only.
  const fuller = folderCover || zone === 'full' ? undefined : () => openTile(name, 'board', folder, true);

  if (!info) {
    const problems = problemsFor(board.problems, name);
    // No folder of that name and nothing broken: a quiet empty place, not an alarm.
    const missing = problems.length === 0;
    return (
      <article className="tile" data-widget={name} data-zone={zone} data-state="error" data-missing={missing ? '' : undefined} aria-label={t('{name}: cannot be shown', { name })}>
        <TileBar
          title={folderCover?.name ?? name}
          mark={missing && !folderCover?.wrong ? undefined : () => (onClose?.(), client.openNotices())}
          onOpen={opener}
          onClose={onClose}
          titleId={titleId}
          folder={folderCover !== undefined}
        />
        <div className="tile-body">
            <TileError
              heading={t("This tile can't be shown")}
              icon={missing ? <SearchIcon size={15} /> : undefined}
              details={
                missing
                  ? [{ text: t('There is no tile called "{name}" in the workspace.', { name }) }]
                  : // The board's problems: the hub's sentences in the page's language by their codes.
                    problems.map((p) => ({ text: saidText(p.message, p.messageSaid), file: p.file }))
              }
            />
        </div>
        {folderCover?.foot}
      </article>
    );
  }

  const title = info.manifest.title;
  const displayTitle = folderCover?.name ?? title;
  const currentFault = fault?.revision === info.revision ? fault.message : null;
  const currentError = runtimeError?.revision === info.revision ? runtimeError.message : null;
  const refreshTrigger = triggers.filter((t) => t.type === 'refresh' && t.widget === name).at(-1);
  const shared = audience && (audience.lists.length > 0 || audience.instance || audience.public !== null || audience.page) ? audience : null;
  const embed = info.embed;
  // A site of the account: no document and no data of its own.
  const site = info.manifest.kind === 'site' ? (info.site ?? { name: info.manifest.site ?? '', public: null }) : undefined;
  const server = board.mode === 'server';
  // A sleeping workspace is woken for what is sent for it (a job's start, a
  // refresh, a routine run now, a connection, a restore), which waits for it meanwhile and says so.
  // Without sleeping this is whether its runner is connected.
  const reachable = canReach(board.workspace);
  const waking = isWaking(board.workspace);
  // A connect script runs from the working folder, which is what the owner's draft shows.
  const connect = server && view === 'draft' && !embed && !site ? info.manifest.connect : undefined;
  // So do jobs: offered on the owner's draft board only.
  const jobs = server && view === 'draft' && !embed && !site && info.manifest.jobs !== undefined;
  // On a board that lives on the hub, a tile whose script, query or job
  // only a workspace runs stays as it is and shows what it last had; it says so.
  const needsWorkspace =
    server && onHub === true && !reachable && !embed && !site && (info.manifest.refresh !== undefined || info.manifest.connect !== undefined || info.manifest.jobs !== undefined || info.manifest.queries !== undefined);
  // The yes to what runs at the connector is the person's own, never a page account's.
  const acting = client.getState().actor !== null;
  const runLine = runsAt ? tileRunLine(runsAt) : null;
  const yesCard = runsAt && !acting && waitsForYes(runsAt) && !notNow ? runsAt : null;
  // Out of the bar at rest, in the title's tooltip and the tile's menu: how current it is, and who sees it.
  const routineShown = info.routine ? routineView(info.routine, routineRun.sending, waking, now) : null;
  const refreshShown = !info.routine && info.refresh ? refreshView(info.refresh, refreshTrigger, refreshRun.sending, runsAt ? false : waking, now) : null;
  const notes = [routineShown?.label ?? refreshShown?.label, shared ? audienceTitle(shared) : null].filter((note): note is string => Boolean(note));
  // A script that runs at the connector runs when the connector is there and has the yes.
  const refreshOnline = runsAt ? runsAt.state === 'approved' && runsAt.online : reachable;
  // Something of it is wrong: one mark in its bar, which opens the notices, where it is said.
  const wrong =
    currentFault !== null ||
    currentError !== null ||
    (!info.routine && info.refresh !== undefined && (info.refresh.ok === false || (info.refresh.missingSecrets?.length ?? 0) > 0 || refreshTrigger?.status === 'failed')) ||
    routineShown?.failed === true ||
    problemsFor(board.problems, name).length > 0 ||
    folderCover?.wrong === true;

  return (
    <article
      className="tile"
      data-widget={name}
      data-zone={zone}
      data-state={currentFault ? 'error' : 'ok'}
      data-refresh={info.refresh ? refreshState(info.refresh, refreshTrigger) : undefined}
      data-shared={shared ? '' : undefined}
      aria-label={displayTitle}
    >
      <TileBar
        title={displayTitle}
        hint={notes.join('\n')}
        // The notices open from the board's bar, so the sheet makes way for them.
        mark={wrong ? () => (onClose?.(), client.openNotices()) : undefined}
        onOpen={opener}
        onClose={onClose}
        titleId={titleId}
        folder={folderCover !== undefined}
        onFull={fuller}
        full={full}
      >
        {embed && <EmbedNote embed={embed} />}
        {site && <SiteOpenLink site={site} title={title} />}
        {shared && <AudienceBadge audience={shared} title={title} onClick={onShare ? () => onShare(name) : undefined} />}
        {info.routine && routineShown ? (
          // The routine keeps it current, and refreshing runs the routine.
          <RoutineControls title={title} routine={info.routine} view={routineShown} online={reachable} run={() => void routineRun.run(info.routine!.id)} />
        ) : (
          refreshShown && (
            <RefreshControls
              title={title}
              view={refreshShown}
              online={refreshOnline}
              offlineTitle={runsAt ? t('It runs at your connector “{name}”, which does not run it now', { name: runsAt.connector }) : undefined}
              run={() => void refreshRun.run()}
            />
          )
        )}
        {connect && <ConnectButton name={name} title={connect.title} widgetTitle={title} online={reachable} client={client} />}
        {jobs && <JobsButton widget={name} title={title} client={client} online={reachable} />}
        {onShare && !shared && (
          <button type="button" className="tile-action tile-action-more" aria-label={t('Share {title}', { title })} title={t('Share')} onClick={() => onShare(name)}>
            <ShareIcon size={14} />
          </button>
        )}
        {server && (
          <TileMenu
            title={displayTitle}
            places={places}
            notes={notes}
            onFull={fuller}
            // Without hover, the bar's other actions are here.
            onRefresh={
              routineShown && info.routine
                ? { label: t('Run the routine “{name}” now', { name: info.routine.title }), disabled: routineShown.running || routineShown.waiting || !reachable, run: () => void routineRun.run(info.routine!.id) }
                : refreshShown
                  ? { label: t('Run the refresh script now'), disabled: refreshShown.busy || !refreshOnline, run: () => void refreshRun.run() }
                  : undefined
            }
            onShare={onShare ? () => onShare(name) : undefined}
            onHistory={() => setHistoryOpen(true)}
            // While a step is open, the set-up card can be brought back.
            onSetup={setup?.open ? setup.showCard : undefined}
            // What runs at the connector, and the yes to it.
            onHome={runsAt?.connectorId && !acting && runsAt.state !== 'refused' && runsAt.state !== 'no_files' ? () => setHomeOpen(true) : undefined}
            // An embed and a site have no page of their own to show or take.
            onOffer={embed || site ? undefined : () => setOfferOpen(true)}
            // Only when what it was taken from has a newer version.
            onUpdate={info.update ? { to: info.update.to, open: () => setUpdateOpen(true) } : undefined}
            // A widget or site a source published from outside.
            published={info.manifest.published ?? site?.from ?? null}
          />
        )}
      </TileBar>
      {!info.routine && info.refresh && <RefreshProblem status={info.refresh} trigger={refreshTrigger} client={client} />}
      {!info.routine && info.refresh?.missingSecrets && info.refresh.missingSecrets.length > 0 && (
        <MissingSecrets names={info.refresh.missingSecrets} onSecrets={onSecrets} />
      )}
      {runLine && (
        <p className="tile-needs-workspace" role="note" data-testid="tile-run-line">
          {runLine}
        </p>
      )}
      {needsWorkspace && (
        <p className="tile-needs-workspace" role="note">
          {t('This tile needs a workspace to stay current. It shows what it last had.')}
        </p>
      )}
      {jobs && <JobStrip widget={name} client={client} />}
      {routineError && (
        <div className="tile-refresh-error" role="alert">
          <p>{routineError}</p>
          <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => setRoutineError(null)}>
            <CloseIcon size={11} />
          </button>
        </div>
      )}
      <div className="tile-body">
          {embed ? (
            board.mode === 'server' ? (
              <EmbedBody key={`${name}:${info.revision}`} embed={embed} title={title} owner onAllow={() => setConsent(true)} />
            ) : (
              <TileError heading={t('Embeds need a hub in server mode')} details={[{ text: t('This tile would show {url}.', { url: embed.url }) }]} />
            )
          ) : site ? (
            server ? (
              <SiteBody key={`${name}:${view}:${info.revision}`} url={info.url} site={site} title={title} owner problems={[...problemsFor(board.problems, name), ...siteProblems(board.problems, site.name)]} />
            ) : (
              <TileError heading={t('Sites need a hub in server mode')} details={[{ text: t('This tile would show the site in sites/{name}/.', { name: site.name }) }]} />
            )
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
              write={(data, base) => client.putData(name, data, base)}
              viewer={board.mode === 'server' ? board.user : null}
              people={info.people !== undefined}
              // The owner's own widget: its writes need no gesture.
              writesNeedGesture={false}
              // On a touch screen it rests until tapped, on the board; opened, it is active from the start.
              restsOnTouch={zone !== 'full'}
              onFault={(message) => setFault({ revision: info.revision, message })}
              onRuntimeError={(message, stack) => {
                client.reportWidgetError(name, message, stack);
                setRuntimeError({ revision: info.revision, message });
              }}
            />
          )}
      </div>
      {folderCover?.foot}
      {consent && embed && <EmbedConsentDialog embed={embed} allow={(host) => client.allowEmbedHost(host)} onClose={() => setConsent(false)} />}
      {homeOpen && runsAt?.connectorId && (
        <TileRunDialog client={client} connectorId={runsAt.connectorId} connector={runsAt.connector} widget={name} title={title} onClose={() => setHomeOpen(false)} />
      )}
      {pushOpen && <PushAddressDialog name={name} title={title} client={client} onClose={() => setPushOpen(false)} />}
      {historyOpen && (
        <WidgetHistoryDialog name={name} title={title} client={client} online={reachable} onClose={() => setHistoryOpen(false)} onPush={embed || site ? undefined : () => setPushOpen(true)} />
      )}
      {offerOpen && <OfferDialog name={name} title={title} client={client} tokens={tokens} onClose={() => setOfferOpen(false)} />}
      {updateOpen && <TileUpdateDialog client={client} widget={name} title={title} onClose={() => setUpdateOpen(false)} />}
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
  if (!info || info.embed || info.site || info.manifest.kind === 'site' || (ref && !info.shared)) return null;
  const view = board.view ?? 'draft';
  return (
    <div className="folder-line-frame" inert>
      <WidgetFrame
        key={`${name}:${view}:${info.revision}`}
        name={ref ? ref.name : name}
        dataKey={name}
        url={info.url}
        view="cover"
        title={info.manifest.title}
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

/**
 * A refresh script ran without secrets it declares: which, and where to set
 * them. It speaks of the last run, which is what the runner reported: a secret set since then counts
 * from the next run.
 */
function MissingSecrets({ names, onSecrets }: { names: readonly string[]; onSecrets?: () => void }) {
  const list = joinAnd(names);
  return (
    <div className="tile-refresh-error tile-missing-secrets" role="note">
      <p>
        <KeyIcon size={11} />{' '}
        {names.length === 1
          ? t('The last run had no {list}: set it in {place}, then refresh.', { list, place: settingsPlace('secrets') })
          : t('The last run had no {list}: set them in {place}, then refresh.', { list, place: settingsPlace('secrets') })}
      </p>
      {onSecrets && (
        <button type="button" className="button button-small" onClick={onSecrets}>
          {t('Open Secrets')}
        </button>
      )}
    </div>
  );
}

interface SharedTileProps {
  /** `@owner/name`: the board entry and the data key. */
  dataKey: string;
  name: string;
  title: string;
  owner: AccountUser;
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
  write?: (data: unknown, base?: string | null) => Promise<unknown>;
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
  /** The board's notices, which the mark of a folder's cover opens. */
  onMark?: () => void;
  /** At rest: opens it as large as the window. */
  onFull?: () => void;
  /** In its sheet: its size, as large as the window or not. */
  full?: SheetFull;
}

/**
 * Someone else's widget, always with the owner's name in the title bar, which the shell draws
 * outside the widget's frame, so the widget can neither hide nor imitate it.
 * Read-only, unless its owner lets the user edit its data: the title bar then says so,
 * and the frame gets `readOnly: false`. A change of access gives the widget a fresh frame, so an
 * open frame never keeps a right that has ended (the hub refuses its writes anyway).
 */
export function SharedTile({
  dataKey,
  name,
  title,
  owner,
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
  viewer = null,
  folderCover,
  places = [],
  onMark,
  onFull,
  full,
  people,
  onPeopleAnswer,
  myName = null,
  peopleTitle,
}: SharedTileProps) {
  const editable = access === 'edit' && write !== undefined && !embed && !site;
  // Without hover, opening it as large as the window is in its menu.
  const noHover = useNoHover();
  const [fault, setFault] = useState<{ revision: string; message: string } | null>(null);
  const [runtimeError, setRuntimeError] = useState<{ revision: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const currentFault = fault?.revision === revision ? fault.message : null;
  const currentError = runtimeError?.revision === revision ? runtimeError.message : null;

  return (
    <article
      className="tile tile-shared"
      data-widget={dataKey}
      data-zone={zone}
      data-state={currentFault ? 'error' : 'ok'}
      data-owner={owner.id}
      data-access={editable ? 'edit' : 'view'}
      aria-label={
        editable
          ? t('{title}, shared by {name} (@{handle}). You can edit it', { title, name: owner.name, handle: owner.id })
          : t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.id })
      }
    >
      <TileBar
        title={folderCover?.name ?? title}
        hint={ownerSentence(owner, editable)}
        error={currentError}
        mark={folderCover?.wrong && onMark ? onMark : undefined}
        owner={owner}
        editable={editable}
        onOpen={onOpen}
        onClose={onClose}
        titleId={titleId}
        folder={folderCover !== undefined}
        onFull={onFull}
        full={full}
      >
        {embed && <EmbedNote embed={embed} />}
        {site && <SiteOpenLink site={site} title={title} />}
        {place}
        {(places.length > 0 || (onFull && noHover)) && <TileMenu title={folderCover?.name ?? title} places={places} onFull={onFull} />}
      </TileBar>
      <div className="tile-body">
          {embed ? (
            <EmbedBody key={`${dataKey}:${revision}`} embed={embed} title={t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.id })} owner={false} />
          ) : site ? (
            <SiteBody key={`${dataKey}:${revision}`} url={url} site={site} title={t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.id })} owner={false} />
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
              title={t('{title}, shared by {name} (@{handle})', { title, name: owner.name, handle: owner.id })}
              tokens={tokens}
              source={source}
              // Another account's widget: in use only after a press on its tile.
              foreign
              write={editable ? write : null}
              viewer={viewer}
              people={people !== undefined && onPeopleAnswer !== undefined}
              // Someone else's widget that the person may edit.
              writesNeedGesture
              onFault={(message) => setFault({ revision, message })}
              onRuntimeError={(message) => setRuntimeError({ revision, message })}
            />
          )}
      </div>
      {folderCover?.foot}
    </article>
  );
}

/** A reference whose widget is not shared with the user: never shared, unshared, or gone. */
function NotSharedTile({
  reference,
  zone,
  onOpen,
  onClose,
  titleId,
  folderCover,
  places = [],
}: {
  reference: string;
  zone: Zone;
  onOpen?: () => void;
  onClose?: () => void;
  titleId?: string;
  folderCover?: FolderCoverOf;
  places?: readonly TileMenuEntry[];
}) {
  return (
    <article
      className="tile tile-unshared"
      data-widget={reference}
      data-zone={zone}
      data-state="not-shared"
      aria-label={t('{reference}: not shared with you', { reference })}
    >
      <TileBar title={folderCover?.name ?? reference} onOpen={onOpen} onClose={onClose} titleId={titleId} folder={folderCover !== undefined}>
        {places.length > 0 && <TileMenu title={folderCover?.name ?? reference} places={places} />}
      </TileBar>
      <div className="tile-body">
          <div className="tile-notice" role="status">
            <span className="tile-notice-icon">
              <LockIcon size={15} />
            </span>
            <p className="tile-notice-heading">{t('Not shared with you')}</p>
            <p className="tile-notice-text">
              {tx('{reference} is no longer shared with you, or it does not exist. Ask its owner, or take it off your board.', { reference: <code>{reference}</code> })}
            </p>
          </div>
      </div>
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
  onOpen,
  onClose,
  titleId,
  folder = false,
  onFull,
  full,
  children,
}: {
  title: string;
  /** The title's tooltip: what the bar shows only on hover or focus, such as how current the tile is. */
  hint?: string;
  /** Someone else's tile: the error its script ran into, as its mark's tooltip. */
  error?: string | null;
  /** One of the person's own tiles that has something wrong: its one mark, which opens the notices. */
  mark?: () => void;
  owner?: AccountUser;
  /** Someone else's widget whose data the user may change. */
  editable?: boolean;
  /** At rest: the title is a button that opens the tile. */
  onOpen?: () => void;
  /** In the sheet: the way out, a back arrow before the title where the sheet is the whole screen, else a close button at the end. */
  onClose?: () => void;
  /** In the sheet: the title's id, which names the sheet. */
  titleId?: string;
  /** The cover of a folder: the title is the folder's name, after the folder's sign. */
  folder?: boolean;
  /** At rest: opens the tile as large as the window, among the actions that show on hover and focus. */
  onFull?: () => void;
  /** In the sheet: whether it is as large as the window, and the button that changes that, before the close button. */
  full?: SheetFull;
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
      {error && (
        <span className="tile-alert" role="img" aria-label={t('Error: {error}', { error })} title={error}>
          <AlertIcon size={14} />
        </span>
      )}
      {mark && (
        <button type="button" className="tile-alert tile-mark" aria-label={t('Something is wrong with {title}. Open the notices', { title })} title={t('Something is wrong. Open the notices')} onClick={mark}>
          <AlertIcon size={14} />
        </button>
      )}
      {owner && <OwnerMark owner={owner} editable={editable} />}
      {onFull && (
        <button type="button" className="tile-action tile-action-more tile-full-open" aria-label={t('Open {title} in full screen', { title })} title={t('Full screen')} onClick={onFull}>
          <ExpandIcon size={14} />
        </button>
      )}
      {children}
      {full && (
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
    </header>
  );
}

/** Who shares someone else's tile with the user, and whether they may change its data. */
function ownerSentence(owner: AccountUser, editable: boolean): string {
  return editable
    ? t('Shared with you by {name} (@{handle}). You can change its data.', { name: owner.name, handle: owner.id })
    : t('Shared with you by {name} (@{handle}). Read-only.', { name: owner.name, handle: owner.id });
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
      <span className="tile-owner-handle">@{owner.id}</span>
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

/** Who of an audience may change the widget's data: list names, and "everyone on this server". */
function audienceEditors(audience: Audience): string[] {
  const editors = audience.lists.filter((l) => l.access === 'edit').map((l) => l.name);
  if (audience.instance === 'edit') editors.push(t('everyone on this server'));
  return editors;
}

/** "Family can edit." or "Family and Friends can edit."; empty when nobody can. */
function editorsSentence(audience: Audience): string {
  const editors = audienceEditors(audience);
  if (editors.length === 0) return '';
  const who = joinAnd(editors);
  return t('{who} can edit.', { who: `${who.charAt(0).toUpperCase()}${who.slice(1)}` });
}

/** "Shared with Family, everyone on this server and anyone with the link." */
export function audienceSentence(audience: Audience): string {
  const parts = audience.lists.map((l) => l.name);
  // After "Shared with": German wants these in the dative.
  if (audience.instance) parts.push(t('everyone on this server#shared with'));
  if (audience.page) parts.push(t('everyone who opens your page'));
  if (audience.public) parts.push(t('anyone with the public link'));
  if (parts.length === 0) return t('Only you can see this tile.');
  return t('Shared with {list}.', { list: joinAnd(parts) });
}

/** Who sees one of the user's own tiles, and who of them may change its data. */
function audienceTitle(audience: Audience): string {
  return [audienceSentence(audience), editorsSentence(audience)].filter(Boolean).join(' ');
}

/**
 * One of the user's own tiles is shared: one small glyph in its bar, the widest audience deciding
 * which (a link anyone can pass on, the page, everyone here, lists). Who sees it is in its name and
 * tooltip, and in the tile's menu; pressed, it opens the share dialog.
 */
function AudienceBadge({ audience, title, onClick }: { audience: Audience; title: string; onClick?: () => void }) {
  const Icon = audience.public ? LinkIcon : audience.page ? PageIcon : audience.instance ? GlobeIcon : UsersIcon;
  const sentence = audienceTitle(audience);
  if (!onClick) {
    return (
      <span className="share-badge" role="img" data-public={audience.public || audience.page ? '' : undefined} aria-label={sentence} title={sentence}>
        <Icon size={13} />
      </span>
    );
  }
  return (
    <button
      type="button"
      className="share-badge"
      data-public={audience.public || audience.page ? '' : undefined}
      title={t('{sentence} Change who sees it.', { sentence })}
      aria-label={t('{sentence} Change who sees {title}', { sentence, title })}
      onClick={onClick}
    >
      <Icon size={13} />
    </button>
  );
}

// --- refresh scripts (server mode) -----------------------------------------------------------

type RefreshState = 'pending' | 'failing' | 'ok' | 'never';

function refreshState(status: RefreshStatus, trigger: TriggerState | undefined): RefreshState {
  if (trigger?.status === 'pending') return 'pending';
  if (status.ok === false) return 'failing';
  return status.ok === true ? 'ok' : 'never';
}

/** A refresh the person starts, from the tile's bar or its menu. */
function useRefreshRun(name: string, client: BoardClient) {
  const [sending, setSending] = useState(false);
  const run = async () => {
    setSending(true);
    try {
      await client.refreshWidget(name);
    } catch (error) {
      client.noteRefreshFailure(
        name,
        error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? t('Your workspace is offline, so the script cannot run now.') : errorSentence(error),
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
  /** "Updated 5 minutes ago", "Refresh failed". */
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
  else if (state === 'failing') label = t('Refresh failed');
  else if (state === 'ok' && last) label = t('Updated {when}', { when: relativeTime(last, now) });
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
 * "Updated 5 minutes ago" or "Refresh failed", and a button that runs the script now. The words show
 * on hover and on focus within the tile; at rest only a refresh that runs shows, as its spinner
 * (styles.css). A failure is the tile's one mark.
 */
function RefreshControls({ title, view, online, offlineTitle, run }: { title: string; view: RefreshView; online: boolean; offlineTitle?: string; run: () => void }) {
  return (
    <>
      <span className="tile-refresh" data-state={view.busy ? 'pending' : view.state} data-waiting={view.waiting ? '' : undefined} title={view.details.join('\n') || undefined}>
        {view.busy && <SpinnerIcon size={12} />}
        <span className="tile-refresh-label">{view.label}</span>
      </span>
      <button
        type="button"
        className="tile-action tile-action-more tile-refresh-button"
        aria-label={t('Refresh {title}', { title })}
        title={online ? t('Run the refresh script now') : (offlineTitle ?? t('Your workspace is offline'))}
        disabled={view.busy || !online}
        onClick={run}
      >
        <RefreshIcon size={14} />
      </button>
    </>
  );
}

/** A run of a tile's routine the person starts, from the tile's bar or its menu. */
function useRoutineRun(client: BoardClient, onError: (message: string | null) => void) {
  const [sending, setSending] = useState(false);
  const run = async (id: string) => {
    setSending(true);
    onError(null);
    try {
      await client.runRoutine(id);
    } catch (error) {
      onError(
        error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error)
          ? t('Your workspace is offline, so the routine cannot run now.')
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
 * "Kept current by Morning, 5 minutes ago", and a button that runs that routine now. The words show
 * on hover and on focus within the tile; at rest only a run that goes shows, as its spinner
 * (styles.css). A run that failed is the tile's one mark; a routine that waits for the person's yes
 * is in the notices.
 */
function RoutineControls({ title, routine, view, online, run }: { title: string; routine: WidgetRoutine; view: RoutineView; online: boolean; run: () => void }) {
  const name = routine.title;
  // A routine that waits for the person's yes keeps nothing current yet: the notices say it waits.
  return (
    <>
      {!view.waiting && (
        <span
          className="tile-refresh tile-routine"
          data-state={view.running || view.turn ? 'pending' : view.failed ? 'failing' : 'ok'}
          data-waiting={view.wakes ? '' : undefined}
          title={view.details.join('\n')}
        >
          {view.running ? <SpinnerIcon size={12} /> : <ClockIcon size={11} />}
          <span className="tile-refresh-label">{view.label}</span>
        </span>
      )}
      <button
        type="button"
        className="tile-action tile-action-more tile-refresh-button"
        aria-label={t('Run {name} for {title} now', { name, title })}
        title={view.waiting ? t('Allow the routine in the routines panel first') : online ? t('Run the routine “{name}” now', { name }) : t('Your workspace is offline')}
        disabled={view.running || view.waiting || !online}
        onClick={run}
      >
        <RefreshIcon size={14} />
      </button>
    </>
  );
}

/** The script's error output, or why a refresh the owner asked for did not happen. */
function RefreshProblem({ status, trigger, client }: { status: RefreshStatus; trigger: TriggerState | undefined; client: BoardClient }) {
  const triggerFailed = trigger?.status === 'failed';
  if (triggerFailed) {
    return (
      <div className="tile-refresh-error" role="alert">
        {/* Why it did not run: the runner's sentence in the page's language. */}
        <p>{trigger.message ? saidText(trigger.message, trigger.messageSaid) : t('The refresh did not run.')}</p>
        <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => client.dismissTrigger(trigger.id)}>
          <CloseIcon size={11} />
        </button>
      </div>
    );
  }
  if (status.ok !== false || trigger?.status === 'pending') return null;
  // The script's own output, as it wrote it; the runner's own sentence in the page's language.
  const message = saidText(status.message.trim(), status.messageSaid) || t('The refresh script failed without an error message.');
  return (
    <div className="tile-refresh-error" role="note" title={message}>
      <pre>{message}</pre>
    </div>
  );
}
