// Pieces of the page around the tiles: the connection state, the top bar with its one menu and the
// bell of the notices (NoticesPanel.tsx), and in server mode the workspace while it is being made or
// wakes, "Shared with me" and the draft/published views.

import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_BOARD_TITLE, type BoardResponse, type WorkspaceStatus } from '@tilee/hub/shared';
import { askSigninOptionsOnce, isWaking, knownSigninOptions, subscribeSigninOptions, type BoardClient, type ClientState, type Connection } from '../client.ts';
import { linkTo, navigate, SETTINGS_ENTRY, useDismiss } from '../hooks.ts';
import { still } from '../lite.ts';
import { t, tx } from '../i18n/index.ts';
import { pageOutdated, subscribePageBuild } from '../page-build.ts';
import { hubDown, subscribeReach } from '../reach.ts';
import { settingsPath, type ShownEntry } from '../settings-place.ts';
import { wall } from '../wall.ts';
import { AccountMenu } from './Account.tsx';
import { AddMenu, type PutBack } from './AddTile.tsx';
import { workspaceBeingMade } from './FirstSteps.tsx';
import { BackIcon, CloseIcon, EyeIcon, MoreIcon, PlugIcon, ReloadIcon, SpinnerIcon, ToTopIcon, WarningIcon } from './icons.tsx';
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

/**
 * Opens the settings window from a page other than the board: the board shows it, and closing it
 * goes back to the page (Board.tsx, `closeSettings`).
 */
export function openSettingsFrom(entry: ShownEntry | null = null): void {
  navigate(settingsPath(entry), { state: { [SETTINGS_ENTRY]: true }, scroll: false });
}

/** The page the bar stands on: its own entry in the menu of the "+" is marked as the current page. */
export type BarPlace = 'board' | 'shared' | 'lists' | 'gallery' | 'tile';

interface TopBarProps {
  bar: React.RefObject<HTMLElement | null>;
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  place: BarPlace;
  /** The board's name, or on another page the way back to the board. */
  heading: React.ReactNode;
  /** What stands between the heading and the controls, for the eye only (looks.ts, `mosaic`). */
  ornament?: React.ReactNode;
  /** The chat's button, in a look that has it here (looks.ts, `chat`). */
  chat?: React.ReactNode;
  /** The heading is a folder's, with the way back: on a wall it is all that shows of the bar. */
  folder?: boolean;
  /** The page's own entries, first in the bar's menu. */
  more?: readonly MoreEntry[];
  /** Opens the settings window; on another page than the board, it opens over the board. */
  onSettings?: () => void;
  /** Shows the First steps card; null where it is not offered. */
  onFirstSteps?: () => void;
  /** The page itself says that the workspace is being set up (the First steps card): the bar does not. */
  makingSaid?: boolean;
  /** How the board puts back a tile from the list of the "+"; another page goes to the board with it. */
  putBack?: PutBack;
}

/**
 * The bar of the board and of the pages around it (Shared with me, the gallery, a tile's full view):
 * the heading, then one row: the workspace while it is being made or wakes, the connection while it
 * is not live, the chat in a look that has it here, the "+" with every way to a new tile (AddTile.tsx),
 * the bell of the notices and the person's button. On a wide screen it stays in view, smaller once the
 * page scrolls; on a phone it scrolls away and the heading goes under it (styles.css). The person's menu
 * holds the page's own entries, the help and First steps, and the person's; a board without accounts has
 * a "…" in its place, and no "+".
 */
export function TopBar({ bar, board, state, client, place, heading, ornament = null, chat = null, folder = false, more = [], onSettings = () => openSettingsFrom(), onFirstSteps, makingSaid = false, putBack }: TopBarProps) {
  const server = board.mode === 'server';
  usePinnedBar(bar);
  const workspaceSteps = () => {
    client.showFirstSteps('workspace');
    // The First steps card is on the board.
    if (place !== 'board') navigate('/');
  };
  // On a wall (wall.ts) the board has no bar; its name stays for a screen reader.
  if (wall && place === 'board') return <header className={folder ? 'wall-folder' : 'sr-only'}>{heading}</header>;
  return (
    <header className="topbar board-bar" ref={bar} data-place={place}>
      <div className="topbar-heading">{heading}</div>
      {ornament}
      <div className="topbar-actions">
        {server && <WorkspaceIndicator workspace={board.workspace} missing={state.workspaceMode === 'hub'} making={workspaceBeingMade(board, state)} makingSaid={makingSaid} onFirstSteps={workspaceSteps} />}
        <ConnectionIndicator connection={state.connection} />
        {chat}
        {server && <AddMenu board={board} state={state} client={client} place={place} putBack={putBack} />}
        <NoticesBell board={board} state={state} client={client} />
        {/* A board without accounts has no person: the same menu behind a "…". */}
        <AccountMenu
          user={server ? board.user : null}
          me={state.me}
          client={client}
          page={more}
          onSettings={server ? onSettings : undefined}
          onFirstSteps={server ? onFirstSteps : undefined}
          actor={state.actor}
        />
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
 * window the bar changed its form again and again. The smaller bar's height is `--bar-pinned` on
 * the root, for what sticks under it.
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
        // On the body too: the browser holds the window by either of them.
        for (const held of [root, document.body]) held.style.overflowAnchor = 'none';
        el.style.setProperty('--bar-rest', `${full}px`);
        el.dataset.scrolled = '';
        const small = height();
        el.style.setProperty('--bar-rest', `${Math.max(0, full - small)}px`);
        // What sticks under the smaller bar (Arrange's bar) stands this far down.
        root.style.setProperty('--bar-pinned', `${small}px`);
        void el.offsetHeight;
        for (const held of [root, document.body]) held.style.overflowAnchor = '';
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
    window.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' });
    bar.current?.querySelector<HTMLElement>('h1[tabindex], a[href], button')?.focus({ preventScroll: true });
  };
  return (
    <button type="button" className="to-top" data-floats="" data-shown={shown ? '' : undefined} aria-label={t('Back to the top')} title={t('Back to the top')} onClick={toTop}>
      <ToTopIcon size={16} />
    </button>
  );
}

/** One entry of the bar's menu, or of the chat's "…" of a tile chat. */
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
  /** A link to the page the person is on. */
  current?: boolean;
  /** The menu stays open while it runs (it says so by being disabled meanwhile). */
  stays?: boolean;
}

/** A "…" and its menu: the chat's, for a tile chat. */
export function MoreMenu({
  entries,
  label,
  className,
  buttonClassName,
  iconSize,
}: {
  entries: readonly MoreEntry[];
  label: string;
  className: string;
  buttonClassName: string;
  iconSize: number;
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
      {open && <MenuPopover ref={ref} label={label} className="more-menu" toggle={`.${buttonClassName.split(' ').pop()}`} groups={[entries]} onClose={close} onEscape={closeAndReturn} />}
    </div>
  );
}

/**
 * A menu of entries in groups with a hairline between them, below a head when there is one. It takes
 * the focus; arrow up and down, Home and End move through the entries; Escape gives it back.
 */
export function MenuPopover({
  ref,
  label,
  className,
  toggle,
  groups,
  children,
  onClose,
  onEscape,
}: {
  ref: React.RefObject<HTMLDivElement | null>;
  label: string;
  className: string;
  /** The selector of the button that opens the menu: a press on it toggles, rather than closes and opens again. */
  toggle: string;
  groups: readonly (readonly MoreEntry[])[];
  /** The menu's head. */
  children?: React.ReactNode;
  onClose: () => void;
  onEscape: () => void;
}) {
  useDismiss(ref, onClose, toggle, onEscape);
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
  };
  return (
    <div className={`menu ${className}`} role="menu" aria-label={label} ref={ref} onKeyDown={onKeyDown}>
      {children}
      {groups.map((group, index) => (
        <Fragment key={group[0]!.key}>
          {index > 0 && <hr className="menu-divider" role="separator" />}
          {group.map((entry) => (
            <MenuEntry key={entry.key} entry={entry} onClose={onClose} />
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** One entry of a menu: a link inside the page or out of it, or a command. */
function MenuEntry({ entry, onClose }: { entry: MoreEntry; onClose: () => void }) {
  if (entry.href) {
    return (
      <a
        role="menuitem"
        className="menu-item"
        data-entry={entry.key}
        href={entry.href}
        aria-current={entry.current ? 'page' : undefined}
        title={entry.title}
        target={entry.external ? '_blank' : undefined}
        rel={entry.external ? 'noopener noreferrer' : undefined}
        onClick={(event) => {
          // Inside the page, which keeps the account's language.
          if (!entry.external) linkTo(entry.href!)(event);
          onClose();
        }}
      >
        {entry.icon}
        {entry.label}
      </a>
    );
  }
  return (
    <button
      type="button"
      role="menuitem"
      className="menu-item"
      data-entry={entry.key}
      disabled={entry.disabled}
      title={entry.title}
      onClick={() => {
        if (!entry.stays) onClose();
        entry.onSelect?.();
      }}
    >
      {entry.icon}
      {entry.label}
    </button>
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
