// Pieces of the page around the widgets: connection state, the problems panel, the top bar's "More"
// menu, and in server mode the workspace status, "Shared with me" and the draft/published views.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { BoardResponse, Problem, WorkspaceStatus } from '@tilee/hub/shared';
import { askSigninOptionsOnce, errorSentence, isWaking, knownSigninOptions, subscribeSigninOptions, wakeFailure, type BoardClient, type ClientState, type Connection } from '../client.ts';
import { linkTo, navigate, relativeTime, SETTINGS_ENTRY, useDismiss, useNow } from '../hooks.ts';
import { formatNumber, t, tx } from '../i18n/index.ts';
import { pageOutdated, subscribePageBuild } from '../page-build.ts';
import { hubDown, subscribeReach } from '../reach.ts';
import { settingsPath, type ShownEntry } from '../settings-place.ts';
import { useNewShared } from '../shared-seen.ts';
import { AccountMenu } from './Account.tsx';
import { workspaceBeingMade } from './FirstSteps.tsx';
import { BackIcon, CloseIcon, EyeIcon, GalleryIcon, MoreIcon, PlugIcon, ReloadIcon, SpinnerIcon, ToTopIcon, UsersIcon, WarningIcon } from './icons.tsx';
import { saidText, toldText, type Told } from '../i18n/said.ts';

/**
 * While the hub does not answer (it is being replaced, or the network is gone): one calm line at
 * the top of every page, which goes by itself once the hub answers again (reach.ts).
 */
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
 * Server mode, in the top bar: the way to what other people share with the user, with how many of
 * those tiles they have not seen there yet (shared-seen.ts).
 */
function SharedWithMeLink({ count, current = false }: { count: number; current?: boolean }) {
  const name = count > 0 ? t('Shared with me: {n} new|Shared with me: {n} new', { n: count }) : t('Shared with me');
  return (
    <a
      className="button shared-link"
      href="/shared"
      onClick={linkTo('/shared')}
      aria-label={name}
      aria-current={current ? 'page' : undefined}
      title={count > 0 ? name : t('Tiles other people share with you')}
    >
      <UsersIcon size={14} />
      <span>{t('Shared with me')}</span>
      {count > 0 && (
        <span className="bar-count" aria-hidden="true" data-testid="shared-count">
          {formatNumber(count)}
        </span>
      )}
    </a>
  );
}

/** The bar's way to the gallery, beside "Shared with me". */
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
  /** At the bar's start, before the workspace and the connection: the board's own states. */
  states?: React.ReactNode;
  /** Before "Shared with me": the page's own buttons. */
  actions?: React.ReactNode;
  /** After the gallery's link. */
  tail?: React.ReactNode;
  /** What "More" holds on a phone besides the gallery. */
  more?: readonly MoreEntry[];
  /** Opens the settings window; on another page than the board, it opens over the board. */
  onSettings?: () => void;
  /** Shows the First steps card; null where it is not offered. */
  onFirstSteps?: () => void;
  /** The account menu's hint to add an e-mail address. */
  nudge?: boolean;
  /** Under the bar's row, such as the problems panel. */
  children?: React.ReactNode;
}

/**
 * The bar of the board and of the pages around it (Shared with me, the gallery, a tile's full view):
 * the heading, then one row of buttons, each the same height, the account at the end. On a wide
 * screen it stays in view, smaller once the page scrolls; on a phone it scrolls away, the heading goes
 * under it, and what does not fit is in "More" (styles.css). Server mode adds the workspace, "Shared
 * with me", the gallery and the account.
 */
export function TopBar({ bar, board, state, client, place, heading, states, actions, tail, more = [], onSettings = () => openSettingsFrom(), onFirstSteps, nudge = false, children }: TopBarProps) {
  const server = board.mode === 'server';
  usePinnedBar(bar);
  // What others share with the person: the count of what is new in "Shared with me".
  useEffect(() => {
    if (server && !state.shared) void client.loadShared();
  }, [server, state.shared, client]);
  const newShared = useNewShared(board.user ?? '', server ? state.shared : null);
  const workspaceSteps = () => {
    client.showFirstSteps('workspace');
    // The First steps card is on the board.
    if (place !== 'board') navigate('/');
  };
  return (
    <header className="topbar board-bar" ref={bar} data-place={place}>
      <div className="topbar-heading">{heading}</div>
      <div className="topbar-actions">
        {states}
        {server && <WorkspaceIndicator workspace={board.workspace} missing={state.workspaceMode === 'hub'} making={workspaceBeingMade(board, state)} onFirstSteps={workspaceSteps} />}
        <ConnectionIndicator connection={state.connection} />
        {actions}
        {server && <SharedWithMeLink count={newShared} current={place === 'shared'} />}
        {server && <GalleryLink current={place === 'gallery'} />}
        {tail}
        <MoreMenu entries={[...more, ...(server && place !== 'gallery' ? [{ key: 'gallery', label: t('Gallery'), icon: <GalleryIcon size={14} />, href: '/gallery' }] : [])]} />
        {server && (
          <AccountMenu
            user={board.user}
            me={state.me}
            client={client}
            onSettings={onSettings}
            nudge={nudge}
            onFirstSteps={onFirstSteps}
            actor={state.actor}
          />
        )}
      </div>
      {children}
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
    <a className="back-link" href="/" onClick={linkTo('/')} aria-label={t('Back to the board: {title}', { title: board.board.title })}>
      <BackIcon size={16} />
      <span>{board.board.title}</span>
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
}

/**
 * On a phone the top bar is one row: what does not fit in it is in this menu (styles.css shows it up
 * to 720 pixels, and hides there the bar's own buttons for the same things). The chat's tile chips
 * have one too, with its own name and class.
 */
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

export function ConnectionIndicator({ connection }: { connection: Connection }) {
  const text = connectionText(connection);
  return (
    <span className="conn" data-connection={connection} title={text.title} role="status">
      <span className="conn-dot" aria-hidden="true" />
      <span className="conn-label">{text.label}</span>
    </span>
  );
}

export function ProblemsButton({
  problems,
  open,
  onToggle,
}: {
  problems: readonly Problem[];
  open: boolean;
  onToggle: () => void;
}) {
  if (problems.length === 0) return null;
  const errors = problems.filter((p) => p.level === 'error').length;
  const label = t('{n} problem|{n} problems', { n: problems.length });
  return (
    <button
      type="button"
      className="problems-button"
      data-level={errors > 0 ? 'error' : 'warning'}
      // On narrow screens only the icon shows: the name stays.
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls="problems-panel"
      onClick={onToggle}
    >
      <WarningIcon size={14} />
      <span>{label}</span>
    </button>
  );
}

export function ProblemsPanel({ problems, onClose }: { problems: readonly Problem[]; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    ref.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (ref.current?.contains(target) || (target as Element).closest?.('.problems-button')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [onClose]);

  const sorted = [...problems].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));

  return (
    <aside id="problems-panel" className="problems-panel" ref={ref} tabIndex={-1} aria-label={t('Workspace problems')}>
      <header className="problems-head">
        <div>
          <h2>{t('Workspace problems')}</h2>
          <p>
            {tx('Your agent sees the same list with {command}.', {
              // i18n-ignore: a command
              command: <code>bin/board check</code>,
            })}
          </p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label={t('Close')}>
          <CloseIcon size={14} />
        </button>
      </header>
      <ul className="problems-list">
        {sorted.map((problem, index) => (
          <li key={index} className="problem" data-level={problem.level}>
            <span className="problem-level">{problem.level === 'error' ? t('error#problem') : t('warning#problem')}</span>
            <div>
              <code className="problem-file">{problem.file}</code>
              {/* The hub's or the runner's sentence in the page's language. */}
              <p className="problem-message">{saidText(problem.message, problem.messageSaid)}</p>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/** Why a wake failed, in one sentence. */
function wakeFailureText(failure: 'start' | 'full'): string {
  return failure === 'full' ? t('The server is full at the moment, so your workspace could not be woken.') : t('Your workspace could not be woken.');
}

/**
 * Server mode: shown while no runner is connected. The board keeps working from the last upload.
 * Where the workspace sleeps, the same place says that it is waking, or, after a
 * wake that failed, that it is asleep; WakeNotice says why, with "Try again".
 * Before there is a workspace it says that there is none yet (`missing`, the board is on the hub),
 * or that the server is setting it up (`making`); both open the First steps card at the workspace's step.
 */
function WorkspaceIndicator({
  workspace,
  missing = false,
  making = false,
  onFirstSteps,
}: {
  workspace: WorkspaceStatus | undefined;
  missing?: boolean;
  making?: boolean;
  onFirstSteps?: () => void;
}) {
  const now = useNow();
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
  // The server is making the workspace: it has never connected, and nothing is wrong. The words of /welcome's strip.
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
  if (!workspace || workspace.online) return null;
  if (isWaking(workspace)) {
    // Its words stay on narrow screens too, where "Workspace offline" shows its icon alone: they are
    // all the page says while it wakes, and only for a few seconds.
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
  const failure = wakeFailure(workspace);
  if (failure) {
    return (
      <span className="ws-offline" data-sleep="failed" role="status" title={wakeFailureText(failure)}>
        <PlugIcon size={13} />
        <span className="ws-offline-label">{t('Workspace asleep')}</span>
      </span>
    );
  }
  const title = workspace.lastSeen
    ? t('Your workspace is offline (last seen {when}). The board still works; refresh scripts, agent runs and restores wait until it is back.', {
        when: relativeTime(workspace.lastSeen, now),
      })
    : t('Your workspace is offline (it has not connected yet). The board still works; refresh scripts, agent runs and restores wait until it is back.');
  return (
    <span className="ws-offline" role="status" title={title}>
      <PlugIcon size={13} />
      <span className="ws-offline-label">{t('Workspace offline')}</span>
    </span>
  );
}

/**
 * A wake that failed, in one sentence with "Try again", below the
 * header beside the indicator's place, where it fits on a phone too. Trying again makes a new wake;
 * the notice goes when the workspace is waking again (the indicator says so) or awake.
 */
export function WakeNotice({ workspace, client }: { workspace: WorkspaceStatus | undefined; client: BoardClient }) {
  const failure = wakeFailure(workspace);
  const [trying, setTrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!failure) return null;
  const tryAgain = async () => {
    setTrying(true);
    setError(null);
    try {
      await client.wakeWorkspace();
    } catch (failed) {
      setError(errorSentence(failed));
    } finally {
      setTrying(false);
    }
  };
  return (
    <div className="view-banner wake-notice" role="alert" data-testid="wake-notice" data-failed={failure}>
      <WarningIcon size={15} />
      <p>
        {wakeFailureText(failure)}
        {error && <span className="wake-notice-error"> {error}</span>}
      </p>
      <button type="button" className="button button-small" disabled={trying} onClick={() => void tryAgain()}>
        {trying && <SpinnerIcon size={12} />}
        {t('Try again')}
      </button>
    </div>
  );
}

/** Server mode: the draft differs from the latest commit, which is what everyone else sees. */
export function UnpublishedIndicator({ onShowPublished }: { onShowPublished: () => void }) {
  return (
    <button
      type="button"
      className="unpublished"
      onClick={onShowPublished}
      // On narrow screens only the dot and the eye show: the name stays.
      aria-label={t('Unpublished changes: view published')}
      title={t('You see your working copy. Others see the latest commit until your agent commits these changes.')}
    >
      <span className="unpublished-dot" aria-hidden="true" />
      <span className="unpublished-label">{t('Unpublished changes')}</span>
      <span className="unpublished-action">
        <EyeIcon size={13} />
        <span className="unpublished-action-text">{t('View published')}</span>
      </span>
    </button>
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
