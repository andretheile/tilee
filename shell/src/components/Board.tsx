import { MarkNotice } from './People.tsx';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  boardOrderForPage,
  compactLayout,
  GROUP_TITLE_MAX,
  parseWidgetRef,
  type BoardResponse,
  type NowBy,
  type NowEntry,
  type PinnedEntry,
  type Said,
  type SharesResponse,
  type SubTileMode,
  type ThemeTokens,
} from '@tilee/hub/shared';
import { addSubTile, bundleInto, setGroupSubMode, setGroupTitle, unbundleFrom, updateSubTiles } from '../bundles.ts';
import { canReach, editWaits, type BoardClient, type ClientState, type TriggerState } from '../client.ts';
import { useCollapsedTiles } from '../collapse.ts';
import { useNewShared } from '../shared-seen.ts';
import { linkTo, navigate, useNowUntil, usePath, useToday } from '../hooks.ts';
import { formatDate, t, tx } from '../i18n/index.ts';
import { AccountMenu } from './Account.tsx';
import { PageFoot } from './Foot.tsx';
import { LoginExpiryNotice } from './Agents.tsx';
import { ArrangeBar, ArrangeButton, useArrangeGrid, useNarrow, useStagedLayout, withWidget, type ArrangeTarget } from './Arrange.tsx';
import { Backdrop } from './Backdrop.tsx';
import { ChatButton, ChatPanel } from './Chat.tsx';
import {
  ConnectionIndicator,
  EditNotice,
  MoreMenu,
  ProblemsButton,
  ProblemsPanel,
  PublishedBanner,
  SharedWithMeLink,
  UnpublishedIndicator,
  ToTop,
  usePinnedBar,
  WakeNotice,
  WorkspaceIndicator,
} from './Chrome.tsx';
import { FirstSteps, useFirstSteps, workspaceBeingMade } from './FirstSteps.tsx';
import { GalleryLink } from './Gallery.tsx';
import { ActingBanner } from './PageAccounts.tsx';
import { nudgeDismissed } from './Mail.tsx';
import { settingsOfPath, settingsPath, type ShownEntry } from '../settings-place.ts';
import { SettingsWindow } from './SettingsWindow.tsx';
import { PasskeyNotice } from './Passkeys.tsx';
import { TermsNotice } from './Terms.tsx';
import { useSharing } from './ShareDialog.tsx';
import { Tile } from './Tile.tsx';
import {
  BackIcon,
  BoardMark,
  CheckIcon,
  ChevronRightIcon,
  CollapseAllIcon,
  ExpandAllIcon,
  GalleryIcon,
  LayersIcon,
  PencilIcon,
  SpinnerIcon,
  TabsIcon,
  UnbundleIcon,
} from './icons.tsx';
import { saidText } from '../i18n/said.ts';
import { useChatShortcut } from '../shortcut.ts';

interface BoardProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  state: ClientState;
}

const DEFAULT_SIZE = { w: 4, h: 3 };

/**
 * Keys stay the same when the agent moves a tile, and the DOM order stays stable: moving an
 * iframe in the DOM reloads it. Visual order comes from CSS (grid placement, or `order`).
 */
function keyed<T extends { widget: string }>(entries: readonly T[]): { key: string; entry: T; order: number }[] {
  const seen = new Map<string, number>();
  const withKeys = entries.map((entry, order) => {
    const n = seen.get(entry.widget) ?? 0;
    seen.set(entry.widget, n + 1);
    return { key: `${entry.widget}#${n}`, entry, order };
  });
  return withKeys.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * The page's order when it has none of its own: the board's tiles of
 * the user's own widgets that some visitor of the page could see, as such a visitor sees them: moved
 * up, each a tile of five fields, a main tile's sub-tiles right after it (the page has no sub-tiles).
 */
function defaultPageOrder(pinned: readonly PinnedEntry[], shares: SharesResponse | null): PinnedEntry[] {
  const order = boardOrderForPage(pinned).filter((entry) => !parseWidgetRef(entry.widget));
  return compactLayout(order, new Set(order.filter((entry) => reachesPage(shares, entry.widget)).map((entry) => entry.widget)), [], true);
}

/** A widget that some visitor of the page could see: on the page, shared with everyone, or with a list. */
function reachesPage(shares: SharesResponse | null, name: string): boolean {
  const audience = shares?.widgets[name];
  return Boolean(audience && (audience.page || audience.instance || audience.lists.length > 0));
}

/** `?arrange=page` and `?arrange=board`, from links on the page and in the settings; read once, then dropped. */
function takeArrange(): ArrangeTarget | null {
  const params = new URLSearchParams(window.location.search);
  const arrange = params.get('arrange') === 'page' ? 'page' : params.get('arrange') === 'board' ? 'board' : null;
  if (arrange) window.history.replaceState(null, '', window.location.pathname);
  return arrange;
}

/** The marker of a history entry the board pushed for the settings window: closing it goes back. */
const PUSHED = 'settings';

/** Whether the settings window's history entry was pushed by this page, so that closing it goes back to what was before. */
function pushedHere(): boolean {
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[PUSHED] === true;
}

export function Board({ board, tokens, client, state }: BoardProps) {
  // Pages exist only when the instance has them (PAGES): otherwise nothing here offers them.
  const pagesOn = board.mode === 'server' && board.pages === true;
  const [queryArrange] = useState(() => {
    const taken = takeArrange();
    return pagesOn || taken !== 'page' ? taken : null;
  });
  const [problemsOpen, setProblemsOpen] = useState(false);
  const closeProblems = useCallback(() => setProblemsOpen(false), []);
  const [chatOpen, setChatOpen] = useState(false);
  const closeChat = useCallback(() => setChatOpen(false), []);
  // Until the account's first chat message, the chat opens on the builder when
  // this page first shows the board. On a narrow screen, where the open chat covers the tiles, only
  // the first time this browser shows the account's board; later the tiles come first.
  useEffect(() => {
    const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;
    if (board.mode === 'server' && client.takeFirstChat(narrow)) setChatOpen(true);
  }, [client, board.mode]);
  // Text for the builder from the gallery or an offer dialog: the chat opens
  // on the builder with it in the input.
  const draft = state.chatDraft;
  useEffect(() => {
    if (draft && board.mode === 'server') setChatOpen(true);
  }, [draft, board.mode]);
  // The settings window is open while the address is `/settings` or one of its entries'.
  const path = usePath();
  const settings = board.mode === 'server' ? settingsOfPath(path) : null;
  /** A part of the settings to show first: the internet levels, from a run that did not start. */
  const [settingsFocus, setSettingsFocus] = useState<'internet' | null>(null);
  /** Opens the window at an entry, or at none; in the window, it changes the entry in place. */
  const openSettings = useCallback((entry: ShownEntry | null = null) => {
    const open = settingsOfPath(window.location.pathname) !== null;
    if (open) navigate(settingsPath(entry), { replace: true, state: window.history.state, scroll: false });
    else {
      setSettingsFocus(null);
      navigate(settingsPath(entry), { state: { [PUSHED]: true }, scroll: false });
    }
  }, []);
  // The browser goes back a moment after it is asked to. A second close before that (one Escape can
  // bring the window's cancel and its close) must not go back again, out of the board.
  const closingSettings = useRef(false);
  const closeSettings = useCallback(() => {
    if (closingSettings.current || settingsOfPath(window.location.pathname) === null) return;
    setSettingsFocus(null);
    if (pushedHere()) {
      closingSettings.current = true;
      window.addEventListener('popstate', () => (closingSettings.current = false), { once: true });
      window.history.back();
    } else navigate('/', { replace: true, scroll: false });
  }, []);
  const openAgents = useCallback(() => openSettings('agents'), [openSettings]);
  // The hint to add an e-mail address, the person's, whose handle the session signed in with.
  const person = state.actor?.id ?? board.user ?? '';
  const [nudgeGone, setNudgeGone] = useState(() => nudgeDismissed(person));
  const nudge = (state.mailOptions?.codes ?? false) && !state.address && !nudgeGone;
  const { title, now, pinned } = board.board;
  const empty = now.length === 0 && pinned.length === 0;
  const server = board.mode === 'server';
  const published = server && board.view === 'published';
  // While the workspace is not ready, the board says so in place of the tiles; a board on the hub has
  // no workspace to wait for, also after a request for one that ended without it.
  const notReady = server && state.onboarding !== null && state.onboarding.workspace.state !== 'ready' && state.workspaceMode !== 'hub';
  // No workspace at all: the board is on the hub.
  const noWorkspace = server && state.workspaceMode === 'hub';
  const sharing = useSharing(board, state, client, pagesOn ? () => openSettings('page') : undefined);
  const openSecrets = useCallback(() => openSettings('secrets'), [openSettings]);
  const openProjects = useCallback(() => openSettings('projects'), [openSettings]);
  const zone = { board, tokens, client, triggers: state.triggers, tileProps: sharing.tileProps, onSecrets: server ? openSecrets : undefined, onProjects: server ? openProjects : undefined, onHub: state.workspaceMode === 'hub' };

  // Each tile folds into its title bar and opens again by itself; "Collapse
  // all" and "Expand all" set every tile. Kept in this browser for this account (collapse.ts).
  const tileNames = [...now.map((e) => e.widget), ...pinned.flatMap((e) => [e.widget, ...(e.subTiles ?? []).map((s) => s.widget)])];
  const folded = useCollapsedTiles(board.user ?? '', tileNames, !published);

  // Main & Sub Tiles: active topic sub-board (null = main board) + active tab per tabbed bundle.
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const [activeTabs, setActiveTabs] = useState<Record<string, string>>({});

  // Arrange mode: wide screens, the owner's draft, server mode.
  const narrow = useNarrow();
  // An edit of the layout wakes a sleeping workspace, or runs directly on the hub.
  const online = canReach(board.workspace) || state.workspaceMode === 'hub';
  const canArrange = server && !published && !narrow;
  const [arranging, setArranging] = useState(queryArrange !== null);
  const [target, setTarget] = useState<ArrangeTarget>(queryArrange ?? 'board');
  const [announcement, setAnnouncement] = useState('');
  const pageOrder = board.board.page?.pinned ?? defaultPageOrder(pinned, state.shares);
  const arrangingPage = arranging && target === 'page';
  const staged = useStagedLayout(arrangingPage ? pageOrder : pinned, (next) => (target === 'page' ? client.savePageLayout(next) : client.saveLayout(next)));
  const layout = arranging ? staged.layout : pinned;
  // Arrange mode shows every tile unfolded; when every tile is folded the header is tightened too.
  const allCollapsed = folded.allCollapsed && !arranging;
  const groupEntry = !arrangingPage && activeGroup ? (layout.find((e) => e.widget === activeGroup) ?? null) : null;

  useEffect(() => {
    if (activeGroup && !layout.some((e) => e.widget === activeGroup)) setActiveGroup(null);
  }, [activeGroup, layout]);

  const stopArranging = useCallback(() => {
    staged.flush();
    setArranging(false);
  }, [staged]);
  // The First steps card: on the person's own board, not while acting for a page account, arranging
  // or in a sub-board. Asked for, it closes what covers it.
  const uncoverFirstSteps = useCallback(() => {
    setChatOpen(false);
    closeSettings();
    setActiveGroup(null);
    if (arranging) stopArranging();
  }, [arranging, stopArranging, closeSettings]);
  const firstSteps = useFirstSteps({
    board,
    state,
    client,
    eligible: server && !published && state.actor === null && !arranging && !groupEntry,
    onAsked: uncoverFirstSteps,
  });
  const showFirstSteps = useCallback(() => client.showFirstSteps('workspace'), [client]);
  const switchTarget = (next: ArrangeTarget) => {
    staged.flush();
    setTarget(next);
    if (next === 'page') setActiveGroup(null);
  };
  useEffect(() => {
    if (arranging && !canArrange) stopArranging();
  }, [arranging, canArrange, stopArranging]);
  useEffect(() => {
    if (!arranging && !activeGroup) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      if (arranging) stopArranging();
      else if (activeGroup) setActiveGroup(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [arranging, activeGroup, stopArranging]);

  const arrange = (next: PinnedEntry[], said: string) => {
    staged.stage(next);
    setAnnouncement(said);
  };

  const titleOf = useCallback(
    (name: string) => board.widgets[name]?.manifest.title ?? state.shared?.widgets.find((w) => w.ref === name)?.manifest.title ?? name,
    [board.widgets, state.shared],
  );

  /** Update a bundle's display mode directly (works both inside and outside Arrange mode). */
  const changeSubMode = useCallback(
    (parentWidget: string, mode: SubTileMode) => {
      const next = setGroupSubMode(layout, parentWidget, mode);
      if (arranging) {
        arrange(next, mode === 'tabs' ? t('Switched topic to tabs.') : t('Switched topic to sub-board.'));
      } else {
        void client.saveLayout(next);
      }
    },
    [layout, arranging, client],
  );

  const { isCollapsed, toggle: toggleTile } = folded;
  const isTileCollapsed = useCallback((widget: string) => !arranging && isCollapsed(widget), [arranging, isCollapsed]);

  // Every tile has its own control, whatever the others are; arrange mode has none.
  const collapseControl = useCallback((widget: string) => (arranging ? undefined : () => toggleTile(widget)), [arranging, toggleTile]);

  const activeTopicTitle = groupEntry ? (groupEntry.groupTitle || titleOf(groupEntry.widget)) : null;

  // What others share with the person: the count of what is new in the bar's "Shared with me", and
  // the arrange tray's list.
  useEffect(() => {
    if (server && !state.shared) void client.loadShared();
  }, [server, state.shared, client]);
  const newShared = useNewShared(board.user ?? '', server ? state.shared : null);
  const bar = useRef<HTMLElement>(null);
  usePinnedBar(bar);

  // Cmd+K on Apple systems, never while typing (shortcut.ts).
  useChatShortcut(server, () => setChatOpen((open) => !open));

  return (
    <div
      className="page"
      data-chat-open={server && chatOpen ? '' : undefined}
      data-collapsed-all={allCollapsed ? '' : undefined}
      data-has-dock={server ? '' : undefined}
    >
      {/*
        One bar: the board's name, then its buttons in one row, each the same height, the account at
        the end. On a wide screen it stays in view, smaller once the board scrolls; on a phone it
        scrolls away, the title goes under it, and what does not fit is in "More" (styles.css).
      */}
      <header className="topbar board-bar" ref={bar}>
        <div className="topbar-heading">
          <div className="topbar-title-row">
            <span className="topbar-mark" aria-hidden="true">
              <BoardMark size={22} />
            </span>
            <h1 className="board-title" tabIndex={-1}>
              {title}
            </h1>
          </div>
          {!allCollapsed && <Today />}
        </div>
        <div className="topbar-actions">
          {server && !published && board.hasUnpublishedChanges && (
            <UnpublishedIndicator onShowPublished={() => client.setView('published')} />
          )}
          <ProblemsButton problems={board.problems} open={problemsOpen} onToggle={() => setProblemsOpen((open) => !open)} />
          {server && <WorkspaceIndicator workspace={board.workspace} missing={noWorkspace} making={workspaceBeingMade(board, state)} onFirstSteps={showFirstSteps} />}
          <ConnectionIndicator connection={state.connection} />
          {!empty && (
            <button
              type="button"
              className="button collapse-all-button"
              aria-label={folded.allCollapsed ? t('Expand all') : t('Collapse all')}
              aria-pressed={folded.allCollapsed}
              disabled={arranging}
              title={folded.allCollapsed ? t('Expand all tiles') : t('Collapse all tiles into title bars')}
              onClick={() => folded.setAll(!folded.allCollapsed)}
            >
              {folded.allCollapsed ? <ExpandAllIcon size={14} /> : <CollapseAllIcon size={14} />}
              <span>{folded.allCollapsed ? t('Expand all') : t('Collapse all')}</span>
            </button>
          )}
          {server && <SharedWithMeLink count={newShared} />}
          {server && <GalleryLink />}
          {canArrange && <ArrangeButton active={arranging} online={online} onToggle={() => (arranging ? stopArranging() : setArranging(true))} />}
          <MoreMenu
            entries={[
              ...(!empty
                ? [
                    {
                      key: 'collapse',
                      label: folded.allCollapsed ? t('Expand all') : t('Collapse all'),
                      icon: folded.allCollapsed ? <ExpandAllIcon size={14} /> : <CollapseAllIcon size={14} />,
                      disabled: arranging,
                      onSelect: () => folded.setAll(!folded.allCollapsed),
                    },
                  ]
                : []),
              ...(server ? [{ key: 'gallery', label: t('Gallery'), icon: <GalleryIcon size={14} />, href: '/gallery' }] : []),
            ]}
          />
          {server && (
            <AccountMenu
              user={board.user}
              me={state.me}
              client={client}
              onSettings={() => openSettings()}
              nudge={nudge}
              onFirstSteps={state.actor === null && !published ? () => client.showFirstSteps() : undefined}
              actor={state.actor}
              options={state.mailOptions}
            />
          )}
        </div>
        {problemsOpen && board.problems.length > 0 && <ProblemsPanel problems={board.problems} onClose={closeProblems} />}
      </header>

      {server && <ActingBanner state={state} client={client} />}
      {server && <LoginExpiryNotice state={state} client={client} />}
      {server && <WakeNotice workspace={board.workspace} client={client} />}
      {/* Terms of use the person has not accepted yet, told until they do. */}
      {server && <TermsNotice state={state} client={client} />}
      {published && <PublishedBanner onBack={() => client.setView('draft')} />}
      {state.editNotice && <EditNotice message={state.editNotice.message} tone={state.editNotice.tone} onDismiss={() => client.dismissEditNotice()} />}
      {/* What the user's tiles marked in their name, said outside the tiles. */}
      {server && <MarkNotice notice={state.markNotice} client={client} settingsHref={settingsPath('people')} />}

      {arranging && (
        <ArrangeBar
          board={board}
          layout={groupEntry ? (groupEntry.subTiles ?? []) : layout}
          allPinned={arrangingPage ? undefined : layout}
          topicLabel={activeTopicTitle}
          online={online}
          waiting={editWaits(state, arrangingPage ? 'page' : 'layout')}
          announcement={announcement}
          onAdd={(name, size) => {
            const tileTitle = titleOf(name);
            if (groupEntry) {
              const resolvedSize = size ?? board.widgets[name]?.manifest.size ?? DEFAULT_SIZE;
              arrange(
                addSubTile(layout, groupEntry.widget, name, resolvedSize),
                t('{title} added to topic “{topic}”.', { title: tileTitle, topic: activeTopicTitle ?? '' }),
              );
            } else {
              arrange(
                withWidget(board, layout, name, size),
                arrangingPage ? t('{title} is on the page.', { title: tileTitle }) : t('{title} is on the board.', { title: tileTitle }),
              );
            }
          }}
          onDone={stopArranging}
          // Only a board that lives on the hub removes a widget from the page.
          onRemove={state.workspaceMode === 'hub' && !canReach(board.workspace) ? async (name) => void (await client.removeWidget(name)) : undefined}
          target={target}
          onTarget={pagesOn ? switchTarget : undefined}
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
          shared={state.shared?.widgets ?? null}
          onCloseGaps={(next, said) => arrange(groupEntry ? updateSubTiles(layout, groupEntry.widget, next) : next, said)}
        />
      )}

      <main data-arranging={arranging ? '' : undefined} data-arranging-page={arrangingPage ? '' : undefined}>
        {firstSteps.shown && (
          <FirstSteps
            board={board}
            state={state}
            client={client}
            card={firstSteps}
            onAgents={openAgents}
            onWorkspaceSettings={() => openSettings('workspace')}
            onBuilder={() => {
              client.setChatTab('builder');
              setChatOpen(true);
            }}
          />
        )}
        {notReady && !arranging ? (
          <WorkspaceWait message={state.onboarding?.workspace.message ? { text: state.onboarding.workspace.message, said: state.onboarding.workspace.messageSaid } : null} />
        ) : groupEntry ? (
          <SubBoardView
            key={groupEntry.widget}
            boardTitle={title}
            entry={groupEntry}
            topicTitle={activeTopicTitle ?? titleOf(groupEntry.widget)}
            zone={zone}
            arranging={arranging}
            canEdit={canArrange && online}
            collapsedAll={allCollapsed}
            isTileCollapsed={isTileCollapsed}
            collapseControl={collapseControl}
            onBack={() => setActiveGroup(null)}
            onModeChange={(mode) => changeSubMode(groupEntry.widget, mode)}
            onArrangeSubs={(nextSubs, said) => arrange(updateSubTiles(layout, groupEntry.widget, nextSubs), said)}
            onUnbundle={(subWidget) => {
              const subTitle = titleOf(subWidget);
              arrange(unbundleFrom(layout, groupEntry.widget, subWidget), t('{title} moved back to the main board.', { title: subTitle }));
            }}
          />
        ) : (
          <>
            {!arrangingPage && (
              <NowZone
                entries={now}
                {...zone}
                collapsedAll={allCollapsed}
                isTileCollapsed={isTileCollapsed}
                collapseControl={collapseControl}
                onDismiss={(widget) => void client.dismissNow(widget).catch(() => {})}
              />
            )}
            {(layout.length > 0 || arranging) && (
              <PinnedGrid
                entries={layout}
                {...zone}
                arranging={arranging}
                arrangingPage={arrangingPage}
                collapsedAll={allCollapsed}
                isTileCollapsed={isTileCollapsed}
                collapseControl={collapseControl}
                activeTabs={activeTabs}
                onSelectTab={(parent, tab) => setActiveTabs((prev) => ({ ...prev, [parent]: tab }))}
                onOpenGroup={(parent) => setActiveGroup(parent)}
                onArrange={arrange}
                onBundleInto={(source, targetWidget) => {
                  arrange(
                    bundleInto(layout, source, targetWidget),
                    t('{title} bundled into {target}.', { title: titleOf(source), target: titleOf(targetWidget) }),
                  );
                }}
                onToggleSubMode={(parent, nextMode) => changeSubMode(parent, nextMode)}
                onSetGroupTitle={(parent, nextTitle) => {
                  arrange(setGroupTitle(layout, parent, nextTitle), t('Updated topic title.'));
                }}
              />
            )}
            {/* On an empty board the First steps card stands in place of the text. */}
            {empty && !arranging && !firstSteps.shown && <EmptyBoard server={server} noWorkspace={noWorkspace} onFirstSteps={showFirstSteps} />}
          </>
        )}
      </main>
      {server && (
        <div className="board-dock-wrap">
          <nav className="board-dock" data-floats="" aria-label={t('Board controls')}>
            <ChatButton
              open={chatOpen}
              running={Object.values(state.chats).some((c) => Boolean(c?.run))}
              onToggle={() => setChatOpen((open) => !open)}
            />
          </nav>
        </div>
      )}
      <ToTop bar={bar} />
      {/* A local hub has no settings; the language switch is at the foot, kept in this browser. A local hub has none of the operator's texts. */}
      {!server && <PageFoot language options={null} />}
      {sharing.dialog}
      {server && chatOpen && (
        <ChatPanel
          board={board}
          state={state}
          client={client}
          tokens={tokens}
          onClose={closeChat}
          onAgents={openAgents}
          onFirstSteps={showFirstSteps}
          onInternet={() => {
            openSettings('agent');
            setSettingsFocus('internet');
          }}
        />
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
          onFirstSteps={showFirstSteps}
          nudge={nudge ? { handle: person, onDismiss: () => setNudgeGone(true) } : null}
        />
      )}
      {/* After a sign-in with the password, the passkeys that no longer sign in here. */}
      {server && state.passkeyNotice && !settings && (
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
      <Backdrop background={board.theme.background} tokens={tokens} pictureUrl={state.assets?.background?.url ?? null} />
    </div>
  );
}

function Today() {
  const today = useToday();
  const text = formatDate(today, { weekday: 'long', day: 'numeric', month: 'long' });
  return <p className="board-date">{text}</p>;
}

interface ZoneProps<T> {
  entries: readonly T[];
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  triggers: readonly TriggerState[];
  /** Server mode: the share action and badge for the user's own tiles. */
  tileProps: ReturnType<typeof useSharing>['tileProps'];
  /** Server mode: opens the settings at Secrets. */
  onSecrets?: () => void;
  /** Server mode: opens the settings at Projects. */
  onProjects?: () => void;
  /** The board lives on the hub. */
  onHub?: boolean;
}

/** Who put an entry into Now, when it was not the user. */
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

function NowZone({
  entries,
  board,
  tokens,
  client,
  triggers,
  tileProps,
  onSecrets,
  onProjects,
  onHub,
  collapsedAll,
  isTileCollapsed,
  collapseControl,
  onDismiss,
}: ZoneProps<NowEntry> & {
  collapsedAll: boolean;
  isTileCollapsed: (widget: string) => boolean;
  collapseControl: (widget: string) => (() => void) | undefined;
  onDismiss: (widget: string) => void;
}) {
  const deadlines = entries.map((e) => (e.until ? Date.parse(e.until) : NaN)).filter(Number.isFinite);
  const now = useNowUntil(deadlines);
  const visible = entries.filter((e) => !e.until || !(Date.parse(e.until) <= now));
  if (visible.length === 0) return null;
  const byOf = (entry: NowEntry) => (entry.by && entry.by !== 'user' ? byLabel(entry.by) : null);
  const captions = !collapsedAll && visible.some((e) => e.reason || byOf(e));

  return (
    <section className="zone zone-now" aria-label={t('Now')}>
      <h2 className="zone-label">{t('Now')}</h2>
      <div className="now-grid" data-captions={captions || undefined} data-collapsed-all={collapsedAll ? '' : undefined}>
        {keyed(visible).map(({ key, entry, order }) => {
          const size = board.widgets[entry.widget]?.manifest.size ?? DEFAULT_SIZE;
          const collapsed = isTileCollapsed(entry.widget);
          const style = { '--w': Math.min(size.w, 12), '--h': size.h, '--order': order } as React.CSSProperties;
          return (
            <div className="now-item" key={key} style={style} data-by={entry.by} data-collapsed={collapsed ? '' : undefined}>
              {captions && (
                <p className="now-reason">
                  <span className="now-reason-text">{entry.reason ?? ''}</span>
                  {byOf(entry) && <span className="now-by">{byOf(entry)}</span>}
                </p>
              )}
              <Tile
                name={entry.widget}
                board={board}
                tokens={tokens}
                client={client}
                triggers={triggers}
                zone="now"
                collapsed={collapsed}
                onToggleCollapse={collapseControl(entry.widget)}
                onHub={onHub}
                {...tileProps(entry.widget)}
                onSecrets={onSecrets}
                onProjects={onProjects}
                onDismiss={() => onDismiss(entry.widget)}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

interface SubBoardViewProps {
  boardTitle: string;
  entry: PinnedEntry;
  topicTitle: string;
  zone: Omit<ZoneProps<never>, 'entries'>;
  arranging: boolean;
  canEdit: boolean;
  collapsedAll: boolean;
  isTileCollapsed: (widget: string) => boolean;
  collapseControl: (widget: string) => (() => void) | undefined;
  onBack: () => void;
  onModeChange: (mode: SubTileMode) => void;
  onArrangeSubs: (nextSubs: PinnedEntry[], said: string) => void;
  onUnbundle: (subWidget: string) => void;
}

/** Topic sub-board view when drilling into a main tile bundle. */
function SubBoardView({
  boardTitle,
  entry,
  topicTitle,
  zone,
  arranging,
  canEdit,
  collapsedAll,
  isTileCollapsed,
  collapseControl,
  onBack,
  onModeChange,
  onArrangeSubs,
  onUnbundle,
}: SubBoardViewProps) {
  const subs = entry.subTiles ?? [];
  const mode: SubTileMode = entry.subMode === 'tabs' ? 'tabs' : 'drill';
  const mainCollapsed = isTileCollapsed(entry.widget);
  const mainStyle = { '--w': Math.min(entry.w, 12), '--h': entry.h } as React.CSSProperties;

  return (
    <div className="subboard">
      <div className="subboard-bar">
        <button type="button" className="button subboard-back" onClick={onBack}>
          <BackIcon size={14} />
          <span>{boardTitle}</span>
        </button>
        <div className="subboard-heading">
          <LayersIcon size={15} />
          <h2 className="subboard-title">{topicTitle}</h2>
          <span className="subboard-count">
            {t('{n} sub-tile|{n} sub-tiles', { n: subs.length })}
          </span>
        </div>
        {canEdit && subs.length > 0 && (
          <div className="segmented subboard-mode" role="radiogroup" aria-label={t('Bundle display mode')}>
            <label>
              <input type="radio" name="subboard-mode" checked={mode === 'drill'} onChange={() => onModeChange('drill')} />
              <span>{t('Sub-board')}</span>
            </label>
            <label>
              <input type="radio" name="subboard-mode" checked={mode === 'tabs'} onChange={() => onModeChange('tabs')} />
              <span>{t('Tabs')}</span>
            </label>
          </div>
        )}
      </div>

      <section className="zone subboard-main" aria-label={t('Main tile')}>
        <h3 className="zone-label">{t('Main tile')}</h3>
        <div className="subboard-main-wrap" style={mainStyle} data-collapsed={mainCollapsed ? '' : undefined}>
          <Tile
            name={entry.widget}
            board={zone.board}
            tokens={zone.tokens}
            client={zone.client}
            triggers={zone.triggers}
            zone="pinned"
            collapsed={mainCollapsed}
            onToggleCollapse={collapseControl(entry.widget)}
            {...zone.tileProps(entry.widget)}
            onSecrets={zone.onSecrets}
            onProjects={zone.onProjects}
            onHub={zone.onHub}
          />
        </div>
      </section>

      <section className="zone subboard-subs" aria-label={t('Sub-tiles')}>
        <h3 className="zone-label">{t('Sub-tiles')}</h3>
        {subs.length > 0 || arranging ? (
          <PinnedGrid
            entries={subs}
            {...zone}
            arranging={arranging}
            arrangingPage={false}
            collapsedAll={collapsedAll}
            isTileCollapsed={isTileCollapsed}
            collapseControl={collapseControl}
            activeTabs={{}}
            onArrange={onArrangeSubs}
            onUnbundle={onUnbundle}
            isSubBoard
          />
        ) : (
          <p className="subboard-empty">{t('No sub-tiles in this topic yet. Use Arrange to add or bundle tiles here.')}</p>
        )}
      </section>
    </div>
  );
}

/**
 * The tabs of a main tile shown as tabs: a tab list as one is used with the
 * keyboard. The chosen tab is in the page's tab order; the arrow keys, Home and End move between the
 * tabs, and Enter or Space chooses one. It stands outside the tile it controls, which is mounted anew
 * for each tab, so the focus stays on the tab that was chosen.
 */
function TabStrip({
  id,
  label,
  tabs,
  active,
  onSelect,
  open,
}: {
  id: string;
  label: string;
  tabs: readonly { widget: string; title: string }[];
  active: string;
  onSelect: (widget: string) => void;
  open?: { label: string; title: string; onOpen: () => void };
}) {
  const list = useRef<HTMLDivElement>(null);
  const move = (event: React.KeyboardEvent, index: number) => {
    const last = tabs.length - 1;
    const to = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
    if (to === null) return;
    event.preventDefault();
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div className="tile-bundle-tabs">
      <div className="tile-bundle-tabs-list" role="tablist" aria-label={label} ref={list}>
        {tabs.map(({ widget, title }, index) => {
          const isActive = widget === active;
          return (
            <button
              key={widget}
              id={`${id}-tab-${index}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls={isActive ? `${id}-panel` : undefined}
              tabIndex={isActive ? 0 : -1}
              className="tile-bundle-tab"
              data-active={isActive ? '' : undefined}
              onClick={() => onSelect(widget)}
              onKeyDown={(event) => move(event, index)}
            >
              {title}
            </button>
          );
        })}
      </div>
      {open && (
        <button type="button" className="tile-bundle-open-icon" title={open.title} aria-label={open.label} onClick={open.onOpen}>
          <LayersIcon size={13} />
        </button>
      )}
    </div>
  );
}

interface PinnedProps extends ZoneProps<PinnedEntry> {
  arranging: boolean;
  arrangingPage: boolean;
  collapsedAll: boolean;
  isTileCollapsed: (widget: string) => boolean;
  collapseControl: (widget: string) => (() => void) | undefined;
  activeTabs: Record<string, string>;
  onSelectTab?: (parent: string, tab: string) => void;
  onOpenGroup?: (parent: string) => void;
  onArrange: (layout: PinnedEntry[], said: string) => void;
  onBundleInto?: (source: string, target: string) => void;
  onToggleSubMode?: (parent: string, mode: SubTileMode) => void;
  onSetGroupTitle?: (parent: string, title: string | null) => void;
  onUnbundle?: (subWidget: string) => void;
  isSubBoard?: boolean;
}

function PinnedGrid({
  entries,
  board,
  tokens,
  client,
  triggers,
  tileProps,
  onSecrets,
  onProjects,
  onHub,
  arranging,
  arrangingPage,
  collapsedAll,
  isTileCollapsed,
  collapseControl,
  activeTabs,
  onSelectTab,
  onOpenGroup,
  onArrange,
  onBundleInto,
  onToggleSubMode,
  onSetGroupTitle,
  onUnbundle,
  isSubBoard = false,
}: PinnedProps) {
  const titleOf = (name: string) => board.widgets[name]?.manifest.title ?? name;
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const gridId = useId();

  const extraLayer = (_index: number, entry: PinnedEntry): React.ReactNode => {
    if (arrangingPage) return null;
    if (isSubBoard && onUnbundle) {
      return (
        <button
          type="button"
          className="arrange-chip"
          title={t('Move this sub-tile back to the main board')}
          onClick={() => onUnbundle(entry.widget)}
        >
          <UnbundleIcon size={12} />
          <span>{t('Main board')}</span>
        </button>
      );
    }
    const subCount = entry.subTiles?.length ?? 0;
    if (subCount > 0) {
      const mode: SubTileMode = entry.subMode === 'tabs' ? 'tabs' : 'drill';
      const nextMode: SubTileMode = mode === 'tabs' ? 'drill' : 'tabs';
      const isEditing = editingTitle === entry.widget;
      return (
        <div className="arrange-bundle-controls">
          {onOpenGroup && (
            <button
              type="button"
              className="arrange-chip"
              title={t('Open this topic to arrange its sub-tiles')}
              onClick={() => onOpenGroup(entry.widget)}
            >
              <LayersIcon size={12} />
              <span>{t('{n} sub-tile|{n} sub-tiles', { n: subCount })}</span>
            </button>
          )}
          {onToggleSubMode && (
            <button
              type="button"
              className="arrange-chip"
              title={nextMode === 'tabs' ? t('Show sub-tiles as in-place tabs') : t('Show sub-tiles as a drill-down sub-board')}
              onClick={() => onToggleSubMode(entry.widget, nextMode)}
            >
              <TabsIcon size={12} />
              <span>{mode === 'tabs' ? t('Tabs') : t('Sub-board')}</span>
            </button>
          )}
          {onSetGroupTitle &&
            (isEditing ? (
              <form
                className="arrange-title-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  onSetGroupTitle(entry.widget, titleDraft);
                  setEditingTitle(null);
                }}
              >
                <input
                  type="text"
                  className="arrange-title-input"
                  value={titleDraft}
                  maxLength={GROUP_TITLE_MAX}
                  placeholder={titleOf(entry.widget)}
                  aria-label={t('Topic title')}
                  autoFocus
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setEditingTitle(null);
                    }
                  }}
                />
                <button type="submit" className="arrange-chip" aria-label={t('Save topic title')}>
                  <CheckIcon size={12} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="arrange-chip"
                title={t('Rename topic')}
                onClick={() => {
                  setTitleDraft(entry.groupTitle ?? '');
                  setEditingTitle(entry.widget);
                }}
              >
                <PencilIcon size={11} />
                <span>{entry.groupTitle || t('Topic name')}</span>
              </button>
            ))}
        </div>
      );
    }

    const targets = entries.filter((other) => other.widget !== entry.widget);
    if (!onBundleInto || targets.length === 0) return null;
    return (
      <label className="arrange-bundle-select-wrap">
        <span className="sr-only">{t('Bundle into topic')}</span>
        <select
          className="arrange-bundle-select"
          value=""
          aria-label={t('Bundle {title} into a main tile', { title: titleOf(entry.widget) })}
          onChange={(e) => {
            const targetWidget = e.target.value;
            if (targetWidget) onBundleInto(entry.widget, targetWidget);
          }}
        >
          <option value="">{t('Bundle into…')}</option>
          {targets.map((other) => (
            <option key={other.widget} value={other.widget}>
              {other.groupTitle || titleOf(other.widget)}
            </option>
          ))}
        </select>
      </label>
    );
  };

  // The same grid and cells in arrange mode, so that no widget frame reloads.
  const arrange = useArrangeGrid({ enabled: arranging, layout: entries, titleOf, onChange: onArrange, extraLayer });
  const shown = arrange.shown;
  // On narrow screens tiles stack in y, then x order.
  const stackOrder = [...shown].sort((a, b) => a.y - b.y || a.x - b.x);
  return (
    <section className="zone zone-pinned" aria-label={isSubBoard ? t('Sub-tiles') : t('Pinned')}>
      <div
        className="grid"
        ref={arrange.gridRef}
        data-arranging={arranging ? '' : undefined}
        data-collapsed-all={collapsedAll ? '' : undefined}
        data-has-collapsed={!arranging && shown.some((e) => isTileCollapsed(e.widget)) ? '' : undefined}
      >
        {keyed(shown).map(({ key, entry, order }) => {
          const subs = !isSubBoard && !arrangingPage ? (entry.subTiles ?? []) : [];
          const hasBundle = subs.length > 0;
          const tabMode = hasBundle && entry.subMode === 'tabs';
          const selectedTab = tabMode ? (activeTabs[entry.widget] ?? entry.widget) : entry.widget;
          const activeWidget = tabMode && (selectedTab === entry.widget || subs.some((s) => s.widget === selectedTab)) ? selectedTab : entry.widget;
          const collapsed = isTileCollapsed(entry.widget);
          const topicLabel = entry.groupTitle || titleOf(entry.widget);

          const style = { ...arrange.cellStyle(order, entry), '--order': stackOrder.indexOf(entry) } as React.CSSProperties;

          const headerBadge =
            hasBundle && (collapsed || !tabMode) && onOpenGroup ? (
              <button
                type="button"
                className="tile-bundle-badge"
                title={t('Open topic “{topic}” ({n} sub-tile)|Open topic “{topic}” ({n} sub-tiles)', { topic: topicLabel, n: subs.length })}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenGroup(entry.widget);
                }}
              >
                <LayersIcon size={11} />
                <span>+{subs.length}</span>
              </button>
            ) : undefined;

          // The tab strip stands in the cell, outside the tile that is keyed by the chosen tab, so that
          // choosing a tab keeps the strip and the focus where they are.
          const tabsId = `${gridId}-${entry.widget}`;
          const tabWidgets = [entry.widget, ...subs.map((s) => s.widget)];
          const strip =
            tabMode && !arranging && !collapsed ? (
              <TabStrip
                id={tabsId}
                label={t('Tiles in {topic}', { topic: topicLabel })}
                tabs={tabWidgets.map((widget) => ({ widget, title: titleOf(widget) }))}
                active={activeWidget}
                onSelect={(widget) => onSelectTab?.(entry.widget, widget)}
                open={
                  onOpenGroup
                    ? { label: t('Open topic “{topic}”', { topic: topicLabel }), title: t('Open topic sub-board'), onOpen: () => onOpenGroup(entry.widget) }
                    : undefined
                }
              />
            ) : undefined;

          const footer =
            hasBundle && !tabMode && !arranging && onOpenGroup ? (
              <button
                type="button"
                className="tile-bundle-footer"
                onClick={() => onOpenGroup(entry.widget)}
                aria-label={t('Open topic “{topic}” with {n} sub-tile|Open topic “{topic}” with {n} sub-tiles', { topic: topicLabel, n: subs.length })}
              >
                <span className="tile-bundle-footer-lead">
                  <LayersIcon size={13} />
                  {entry.groupTitle && <strong className="tile-bundle-topic">{entry.groupTitle}</strong>}
                  <span className="tile-bundle-chips">
                    {subs.slice(0, 3).map((sub) => (
                      <span key={sub.widget} className="tile-bundle-chip">
                        {titleOf(sub.widget)}
                      </span>
                    ))}
                    {subs.length > 3 && <span className="tile-bundle-chip">+{subs.length - 3}</span>}
                  </span>
                </span>
                <span className="tile-bundle-footer-go">
                  <span>{t('{n} sub-tile|{n} sub-tiles', { n: subs.length })}</span>
                  <ChevronRightIcon size={13} />
                </span>
              </button>
            ) : undefined;

          // A frame belongs to one tile: a tab of another widget mounts that widget's own frame.
          const tile = (
            <Tile
              key={activeWidget}
              name={activeWidget}
              board={board}
              tokens={tokens}
              client={client}
              triggers={triggers}
              zone="pinned"
              collapsed={collapsed}
              onToggleCollapse={collapseControl(entry.widget)}
              collapseTitle={hasBundle ? topicLabel : undefined}
              titleOverride={hasBundle && (collapsed || (tabMode && entry.groupTitle)) ? topicLabel : undefined}
              headerBadge={headerBadge}
              footer={footer}
              {...tileProps(activeWidget)}
              onSecrets={onSecrets}
              onProjects={onProjects}
              onHub={onHub}
            />
          );

          return (
            <div
              className="cell"
              key={key}
              style={style}
              data-moving={arrange.isMoving(order) ? '' : undefined}
              data-collapsed={collapsed ? '' : undefined}
              data-bundled={hasBundle ? (tabMode ? 'tabs' : 'drill') : undefined}
              data-tab-strip={strip ? '' : undefined}
            >
              {strip}
              {strip ? (
                <div className="tile-bundle-panel" role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-tab-${tabWidgets.indexOf(activeWidget)}`}>
                  {tile}
                </div>
              ) : (
                tile
              )}
              {arrange.layer(order, entry)}
            </div>
          );
        })}
        {arrange.target}
      </div>
    </section>
  );
}

/** In place of the tiles while the workspace is not ready; a workspace that failed says so. */
function WorkspaceWait({ message }: { message: { text: string; said?: Said | null } | null }) {
  return (
    <div className="board-wait" role="status" data-testid="workspace-wait">
      {!message && <SpinnerIcon size={16} />}
      {/* A workspace that could not be made: the hub's sentence in the page's language. */}
      <p>{message ? saidText(message.text, message.said) : t('Your workspace is still being set up. Your board appears here in a moment.')}</p>
    </div>
  );
}

function EmptyBoard({ server, noWorkspace, onFirstSteps }: { server: boolean; noWorkspace: boolean; onFirstSteps: () => void }) {
  // An empty board points to the builder and to the gallery; without a workspace there is no
  // builder yet, and the First steps card shows the way to one.
  if (server && noWorkspace) {
    return (
      <div className="empty">
        <p className="empty-title">{t('Nothing here yet.')}</p>
        <p className="empty-text">
          {tx('Take a ready-made tile from {gallery}. For tiles of your own you need a workspace: {steps} shows how to get one.', {
            gallery: (
              <a href="/gallery" onClick={linkTo('/gallery')}>
                {t('the gallery')}
              </a>
            ),
            steps: (
              <button type="button" className="link-button" onClick={onFirstSteps}>
                {t('First steps')}
              </button>
            ),
          })}
        </p>
      </div>
    );
  }
  if (server) {
    return (
      <div className="empty">
        <p className="empty-title">{t('Nothing here yet.')}</p>
        <p className="empty-text">
          {tx('Tell the builder what you’d like to see, or {gallery} for ideas.', {
            gallery: (
              <a href="/gallery" onClick={linkTo('/gallery')}>
                {t('look at the gallery')}
              </a>
            ),
          })}
        </p>
      </div>
    );
  }
  return (
    <div className="empty">
      <p className="empty-title">{t('Nothing on the board yet')}</p>
      <p className="empty-text">
        {tx('Ask your agent for a tile. Each one lives in {folder} in the workspace, and {file} says where it goes.', {
          // i18n-ignore: a folder and a file of the workspace
          folder: <code>widgets/&lt;name&gt;/</code>,
          // i18n-ignore
          file: <code>board.json</code>,
        })}
      </p>
    </div>
  );
}
