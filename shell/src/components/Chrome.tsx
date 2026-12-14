// Pieces of the page around the tiles: the connection state, the top bar with its "More" menu and the
// bell of the notices (NoticesPanel.tsx), and in server mode the workspace while it is being made or
// wakes, "Shared with me" and the draft/published views.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_BOARD_TITLE, type BoardResponse, type WorkspaceStatus } from '@tilee/hub/shared';
import { askSigninOptionsOnce, isWaking, knownSigninOptions, subscribeSigninOptions, type BoardClient, type ClientState, type Connection } from '../client.ts';
import { linkTo, navigate, SETTINGS_ENTRY, useDismiss } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { pageOutdated, subscribePageBuild } from '../page-build.ts';
import { hubDown, subscribeReach } from '../reach.ts';
import { settingsPath, type ShownEntry } from '../settings-place.ts';
import { AccountMenu } from './Account.tsx';
import { workspaceBeingMade } from './FirstSteps.tsx';
import { HelpMark } from './Foot.tsx';
import { BackIcon, CloseIcon, EyeIcon, GalleryIcon, MoreIcon, PlugIcon, ReloadIcon, SpinnerIcon, ToTopIcon, UsersIcon, WarningIcon } from './icons.tsx';
import { NoticesBell } from './NoticesPanel.tsx';
import { toldText, type Told } from '../i18n/said.ts';

/**
 * While the hub does not answer (it is being replaced, or the network is gone): one calm line at
 * the top of every page, which goes by itself once the hub answers again (reach.ts).
 */
/** A board's title as the page shows it: a board that names none is "My board" in the page's language. */
export function boardTitle(title: string): string {
  return title === DEFAULT_BOARD_TITLE ? t('My board') : title;
}

export function ReachBanner() {
  const down = useSyncExternalStore(subscribeReach, hubDown);
  if (!down) return null;
  return (
    <div className="reach-banner" role="status" aria-live="polite">
      <SpinnerIcon size={13} />
      <span>{t('The server is not reachable right now. Waiting for it to come back…')}</span>
    </div>
  );
}

/** The words of the notice that the page is older than the one the hub serves, with the app's name. */
function outdatedSentence(app: string): string {
  return t('{app} was updated. Reload this page to go on with the new version.', { app });
}

function OutdatedNotice({ app, className }: { app: string; className: string }) {
  return (
    <div className={className} role="status" aria-live="polite" data-testid="page-outdated">
      <span>{outdatedSentence(app)}</span>
      <button type="button" className="button button-small" onClick={() => window.location.reload()}>
        <ReloadIcon size={12} />
        {t('Reload')}
      </button>
    </div>
  );
}

/**
 * Once the hub serves another build of the page than this one (page-build.ts): one line at the foot
 * of every page, which stays until the page is loaded again. A modal dialog makes the rest of the
 * page unreachable, so every open one shows the same line at its top as well.
 */
export function PageBuildNotice() {
  const outdated = useSyncExternalStore(subscribePageBuild, pageOutdated);
  // The app's name, from what the hub tells every page about itself; asked only for this notice.
  const app = useSyncExternalStore(subscribeSigninOptions, knownSigninOptions)?.appName ?? '';
  useEffect(() => {
    if (outdated) askSigninOptionsOnce();
  }, [outdated]);
  const dialogs = useOpenDialogs(outdated);
  if (!outdated || !app) return null;
  return (
    <>
      <OutdatedNotice app={app} className="outdated-banner" />
      {dialogs.map(({ dialog, holder }) => (
        <DialogPortal key={dialogKey(dialog)} holder={holder} app={app} />
      ))}
    </>
  );
}

function DialogPortal({ holder, app }: { holder: HTMLElement; app: string }) {
  return createPortal(<OutdatedNotice app={app} className="outdated-dialog" />, holder);
}

const dialogKeys = new WeakMap<HTMLDialogElement, number>();
let lastDialogKey = 0;
function dialogKey(dialog: HTMLDialogElement): number {
  let key = dialogKeys.get(dialog);
  if (key === undefined) dialogKeys.set(dialog, (key = ++lastDialogKey));
  return key;
}

/**
 * The modal dialogs open now, each with an element of its own at its start for the notice; watched
 * only while `active`. The elements are the page's, not React's: React leaves alone what it did not
 * make in a dialog, and each goes when its dialog closes.
 */
function useOpenDialogs(active: boolean): { dialog: HTMLDialogElement; holder: HTMLElement }[] {
  const [open, setOpen] = useState<{ dialog: HTMLDialogElement; holder: HTMLElement }[]>([]);
  useEffect(() => {
    if (!active) return;
    const holders = new Map<HTMLDialogElement, HTMLElement>();
    const look = () => {
      const modal = [...document.querySelectorAll('dialog')].filter((dialog) => dialog.matches(':modal'));
      let changed = false;
      for (const [dialog, holder] of holders) {
        if (modal.includes(dialog)) continue;
        holder.remove();
        holders.delete(dialog);
        changed = true;
      }
      for (const dialog of modal) {
        if (holders.has(dialog)) continue;
        const holder = document.createElement('div');
        holder.className = 'outdated-dialog-holder';
        dialog.prepend(holder);
        holders.set(dialog, holder);
        changed = true;
      }
      if (changed) setOpen([...holders].map(([dialog, holder]) => ({ dialog, holder })));
    };
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    return () => {
      observer.disconnect();
      for (const holder of holders.values()) holder.remove();
      setOpen([]);
    };
  }, [active]);
  return open;
}

/** The bar's way to the gallery, its first button. */
function GalleryLink({ current = false }: { current?: boolean }) {
  return (
    <a
      className="button gallery-link"
      href="/gallery"
      onClick={linkTo('/gallery')}
      aria-label={t('Gallery')}
      aria-current={current ? 'page' : undefined}
      title={t('Tiles to take, and ideas to ask for')}
    >
      <GalleryIcon size={14} />
      <span>{t('Gallery')}</span>
    </a>
  );
}

/**
 * Opens the settings window from a page other than the board: the board shows it, and closing it
 * goes back to the page (Board.tsx, `closeSettings`).
 */
export function openSettingsFrom(entry: ShownEntry | null = null): void {
  navigate(settingsPath(entry), { state: { [SETTINGS_ENTRY]: true }, scroll: false });
}

/** The page the bar stands on, when it is not the board: its own link in the bar is marked as the current page. */
type BarPlace = 'board' | 'shared' | 'lists' | 'gallery' | 'tile';

interface TopBarProps {
  bar: React.RefObject<HTMLElement | null>;
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  place: BarPlace;
  /** The board's name, or on another page the way back to the board. */
  heading: React.ReactNode;
  /** The page's own entries of "More", before "Shared with me". */
  more?: readonly MoreEntry[];
  /** The page's own entries of "More", after "Shared with me". */
  moreAfter?: readonly MoreEntry[];
  /** Opens the settings window; on another page than the board, it opens over the board. */
  onSettings?: () => void;
  /** Shows the First steps card; null where it is not offered. */
  onFirstSteps?: () => void;
  /** The page itself says that the workspace is being set up (the First steps card): the bar does not. */
  makingSaid?: boolean;
}

/**
 * The bar of the board and of the pages around it (Shared with me, the gallery, a tile's full view):
 * the heading, then one row: the workspace while it is being made or wakes, the gallery, the bell of
 * the notices, "More" and the account. On a wide screen it stays in view, smaller once the page
 * scrolls; on a phone it scrolls away and the heading goes under it (styles.css). "More" holds the
 * page's own entries and, in server mode, "Shared with me".
 */
export function TopBar({ bar, board, state, client, place, heading, more = [], moreAfter = [], onSettings = () => openSettingsFrom(), onFirstSteps, makingSaid = false }: TopBarProps) {
  const server = board.mode === 'server';
  usePinnedBar(bar);
  const workspaceSteps = () => {
    client.showFirstSteps('workspace');
    // The First steps card is on the board.
    if (place !== 'board') navigate('/');
  };
  const shared: MoreEntry[] =
    server && place !== 'shared'
      ? [
          {
            key: 'shared',
            label: t('Shared with me'),
            icon: <UsersIcon size={14} />,
            href: '/shared',
          },
        ]
      : [];
  return (
    <header className="topbar board-bar" ref={bar} data-place={place}>
      <div className="topbar-heading">{heading}</div>
      <div className="topbar-actions">
        {server && <WorkspaceIndicator workspace={board.workspace} missing={state.workspaceMode === 'hub'} making={workspaceBeingMade(board, state)} makingSaid={makingSaid} onFirstSteps={workspaceSteps} />}
        <ConnectionIndicator connection={state.connection} />
        {server && <GalleryLink current={place === 'gallery'} />}
        <NoticesBell board={board} state={state} client={client} />
        <MoreMenu entries={[...more, ...shared, ...moreAfter]} />
        {/* A board without accounts has no account menu: the help's "?" in its place. */}
        {!server && <HelpMark />}
        {server && (
          <AccountMenu
            user={board.user}
            me={state.me}
            client={client}
            onSettings={onSettings}
            onFirstSteps={onFirstSteps}
            actor={state.actor}
          />
        )}
      </div>
    </header>
  );
}

/** On a page other than the board, the account menu's "First steps": the card is on the board. */
export function firstSteps(state: ClientState, client: BoardClient): (() => void) | undefined {
  if (state.actor !== null) return undefined;
  return () => {
    client.showFirstSteps();
    navigate('/');
  };
}

/** On a page other than the board, the bar's heading: the way back to the board, by its name. */
export function BackToBoard({ board }: { board: BoardResponse }) {
  return (
    <a className="back-link" href="/" onClick={linkTo('/')} aria-label={t('Back to the board: {title}', { title: boardTitle(board.board.title) })}>
      <BackIcon size={16} />
      <span>{boardTitle(board.board.title)}</span>
    </a>
  );
}

/**
 * Marks the top bar `data-scrolled` while the page is scrolled down: on a wide screen, where the bar
 * stays in view, it takes its smaller form then (styles.css). Set on the element itself, so that a
 * scroll does not render the board again.
 *
 * The smaller bar leaves the room of the full one to the page (`--bar-rest`, the difference, below
 * it): nothing under the bar moves and the page stays as long as it was. Without that the browser
 * scrolled back by what the bar had lost, to hold what was in view in its place, and at the top
 * again the bar grew: a small scroll went back by itself, and on a page hardly longer than the
 * window the bar changed its form again and again.
 */
function usePinnedBar(bar: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      const el = bar.current;
      if (!el) return;
      const scrolled = window.scrollY > 4;
      if (scrolled === 'scrolled' in el.dataset) return;
      if (scrolled) {
        // To measure the smaller bar the page is laid out once with too much room below it (never
        // too little: a shorter page would pull the scroll position back), and the browser does
        // not hold the page for that one layout.
        // Measured to the fraction of a pixel (offsetHeight rounds), so that the page's length stays exact.
        const root = document.documentElement;
        const height = () => el.getBoundingClientRect().height;
        const full = height();
        root.style.overflowAnchor = 'none';
        el.style.setProperty('--bar-rest', `${full}px`);
        el.dataset.scrolled = '';
        el.style.setProperty('--bar-rest', `${Math.max(0, full - height())}px`);
        void el.offsetHeight;
        root.style.overflowAnchor = '';
      } else {
        delete el.dataset.scrolled;
        el.style.removeProperty('--bar-rest');
      }
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(look);
    };
    look();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [bar]);
}

/**
 * "Back to the top", in the lower right corner, at every width. It shows once the top bar is out of
 * sight; where the bar stays in view (a wide screen, usePinnedBar and styles.css), once the page has
 * scrolled a screen's height. It brings the page to the top, at once where the person asked for less
 * motion, and the keyboard's focus to the bar's first thing, so that it is not lost with the button.
 */
export function ToTop({ bar }: { bar: React.RefObject<HTMLElement | null> }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      const el = bar.current;
      if (!el) return;
      const pinned = getComputedStyle(el).position === 'sticky';
      setShown(pinned ? window.scrollY > window.innerHeight : el.getBoundingClientRect().bottom < 0);
    };
    const onChange = () => {
      if (!frame) frame = window.requestAnimationFrame(look);
    };
    look();
    window.addEventListener('scroll', onChange, { passive: true });
    window.addEventListener('resize', onChange);
    return () => {
      window.removeEventListener('scroll', onChange);
      window.removeEventListener('resize', onChange);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [bar]);
  const toTop = () => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
    bar.current?.querySelector<HTMLElement>('h1[tabindex], a[href], button')?.focus({ preventScroll: true });
  };
  return (
    <button type="button" className="to-top" data-floats="" data-shown={shown ? '' : undefined} aria-label={t('Back to the top')} title={t('Back to the top')} onClick={toTop}>
      <ToTopIcon size={16} />
    </button>
  );
}

/** One entry of the top bar's "More" menu. */
export interface MoreEntry {
  key: string;
  label: string;
  icon: React.ReactNode;
  /** A link's address; otherwise `onSelect` runs. */
  href?: string;
  /** The link leads out of the page, into a new tab. */
  external?: boolean;
  onSelect?: () => void;
  disabled?: boolean;
  /** What it does, or why it cannot now. */
  title?: string;
}

/** The top bar's "More": what a person uses now and then, out of the bar at rest. The chat's tile chips have one too, with its own name and class. */
export function MoreMenu({
  entries,
  label = t('More'),
  className = 'topbar-more',
  buttonClassName = 'button topbar-more-button',
  iconSize = 16,
}: {
  entries: readonly MoreEntry[];
  label?: string;
  className?: string;
  buttonClassName?: string;
  iconSize?: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  if (entries.length === 0) return null;
  return (
    <div className={className}>
      <button
        ref={button}
        type="button"
        className={buttonClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreIcon size={iconSize} />
      </button>
      {open && <MorePopover ref={ref} label={label} toggle={`.${buttonClassName.split(' ').pop()}`} entries={entries} onClose={close} onEscape={closeAndReturn} />}
    </div>
  );
}

function MorePopover({
  ref,
  label,
  toggle,
  entries,
  onClose,
  onEscape,
}: {
  ref: React.RefObject<HTMLDivElement | null>;
  label: string;
  /** The selector of the button that opens the menu: a press on it toggles, rather than closes and opens again. */
  toggle: string;
  entries: readonly MoreEntry[];
  onClose: () => void;
  onEscape: () => void;
}) {
  useDismiss(ref, onClose, toggle);
  useEffect(() => ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus(), [ref]);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].filter((el) => !(el instanceof HTMLButtonElement && el.disabled));
    const current = document.activeElement instanceof HTMLElement ? items.indexOf(document.activeElement) : -1;
    const move = (to: number) => {
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(current + 1);
    else if (event.key === 'ArrowUp') move(current < 0 ? -1 : current - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(-1);
    else if (event.key === 'Escape') {
      event.stopPropagation();
      onEscape();
    }
  };
  return (
    <div className="menu topbar-more-menu" role="menu" aria-label={label} ref={ref} onKeyDown={onKeyDown}>
      {entries.map((entry) =>
        entry.href ? (
          <a
            key={entry.key}
            role="menuitem"
            className="menu-item"
            href={entry.href}
            target={entry.external ? '_blank' : undefined}
            rel={entry.external ? 'noopener noreferrer' : undefined}
            onClick={(event) => {
              if (!entry.external) linkTo(entry.href!)(event);
              onClose();
            }}
          >
            {entry.icon}
            {entry.label}
          </a>
        ) : (
          <button
            key={entry.key}
            type="button"
            role="menuitem"
            className="menu-item"
            disabled={entry.disabled}
            title={entry.title}
            onClick={() => {
              onClose();
              entry.onSelect?.();
            }}
          >
            {entry.icon}
            {entry.label}
          </button>
        ),
      )}
    </div>
  );
}

/** The connection's name in the header, and what it means. */
function connectionText(connection: Connection): { label: string; title: string } {
  switch (connection) {
    case 'connecting':
      return { label: t('Connecting'), title: t('Connecting to the hub') };
    case 'live':
      return { label: t('Live'), title: t('Connected: changes appear as they happen') };
    case 'reconnecting':
      return { label: t('Reconnecting'), title: t('Lost the connection to the hub; trying again') };
    case 'offline':
      return { label: t('Offline'), title: t('Not connected to the hub; retrying shortly') };
  }
}

/**
 * The connection, said only while it is not live. The element stays while it is, hidden, so that a
 * screen reader hears it when it changes (a status region has to be there before its words change).
 */
export function ConnectionIndicator({ connection }: { connection: Connection }) {
  const text = connectionText(connection);
  return (
    <span className="conn" data-connection={connection} title={text.title} role="status" hidden={connection === 'live'}>
      <span className="conn-dot" aria-hidden="true" />
      <span className="conn-label">{text.label}</span>
    </span>
  );
}

/**
 * Server mode: the workspace in the bar while the server is setting it up (`making`) or it wakes,
 * and before there is one (`missing`, the board is on the hub); `missing` and `making` open the
 * First steps card at the workspace's step. A workspace that is offline, or whose wake failed, is in the notices.
 */
function WorkspaceIndicator({
  workspace,
  missing = false,
  making = false,
  makingSaid = false,
  onFirstSteps,
}: {
  workspace: WorkspaceStatus | undefined;
  missing?: boolean;
  making?: boolean;
  makingSaid?: boolean;
  onFirstSteps?: () => void;
}) {
  // The board is on the hub: there is no workspace to be offline, and the First steps card shows the way to one.
  if (missing && onFirstSteps) {
    return (
      <button type="button" className="ws-offline" data-missing="" aria-label={t('No workspace yet')} title={t('First steps shows how to get a workspace.')} onClick={onFirstSteps}>
        <PlugIcon size={13} />
        <span className="ws-offline-label">{t('No workspace yet')}</span>
      </button>
    );
  }
  if (missing) return null;
  // The server is making the workspace: it has never connected, and nothing is wrong. The words of
  // /welcome's strip, unless the page says it already.
  if (making && makingSaid) return null;
  if (making && onFirstSteps) {
    return (
      <button
        type="button"
        className="ws-offline"
        data-making=""
        aria-label={t('Setting up your workspace')}
        title={t('The private place on the server where your AI builds your board. This usually takes less than a minute.')}
        onClick={onFirstSteps}
      >
        <SpinnerIcon size={13} />
        <span className="ws-offline-label">{t('Setting up your workspace')}</span>
      </button>
    );
  }
  if (!workspace || workspace.online || !isWaking(workspace)) return null;
  // Its words stay on narrow screens too: they are all the page says while it wakes, and only for a
  // few seconds.
  return (
    <span
      className="ws-offline"
      data-sleep="waking"
      role="status"
      title={t('Your workspace was asleep and is waking now. The board works meanwhile; what needs your workspace waits for it.')}
    >
      <SpinnerIcon size={13} />
      <span className="ws-waking-label">{t('Waking your workspace…')}</span>
    </span>
  );
}

export function PublishedBanner({ onBack }: { onBack: () => void }) {
  return (
    <div className="view-banner" role="status">
      <EyeIcon size={15} />
      <p>{tx('You are looking at the {published} board: the latest commit, as others see it.', { published: <strong>{t('published#board')}</strong> })}</p>
      <button type="button" className="button button-small" onClick={onBack}>
        {t('Back to your draft')}
      </button>
    </div>
  );
}

/** An edit from the page that did not happen: the board went back. */
export function EditNotice({ message, tone, onDismiss }: { message: Told; tone?: 'info'; onDismiss: () => void }) {
  return (
    <div className="view-banner edit-notice" role={tone === 'info' ? 'status' : 'alert'} data-tone={tone}>
      {tone === 'info' ? <EyeIcon size={15} /> : <WarningIcon size={15} />}
      {/* In the page's language when it is shown, the runner's words too. */}
      <p>{toldText(message)}</p>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={onDismiss}>
        <CloseIcon size={13} />
      </button>
    </div>
  );
}
