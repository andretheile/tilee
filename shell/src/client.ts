// The shell's connection to the hub: the board, the live event stream and a cache of widget data.
// In server mode also the account (sign-in state), the two views of the board, the history, the
// triggers the owner started (restore, refresh). Data of someone else's widget is cached under its
// reference (`@owner/name`), which can never clash with a widget name of the user's own. Also the two
// conversations of the chat and the time zone.

import { closeLogin, runs, signIn } from './agents/index.ts';
import {
  conversationMode,
  parseWidgetRef,
  type AccountUser,
  type AgentName,
  type AppGrantsResponse,
  type AuthorizationAnswer,
  type AuthorizationDecision,
  type AuthorizationView,
  type AssetsResponse,
  type BoardResponse,
  type BoardView,
  type AddressStarted,
  type CodeCurrent,
  type CodeResent,
  type CodeStarted,
  type CodeVerified,
  type HandleCheck,
  type TermsResponse,
  type SigninOptions,
  type PasskeyInfo,
  type PasskeyOptionsResponse,
  type PasskeysResponse,
  type ConfirmReturn,
  type IdentitiesResponse,
  type IdentityInfo,
  type OidcStartResponse,
  type SignupIdentityResponse,
  type EmbedHostsResponse,
  type HistoryResponse,
  type NewAccountsResponse,
  type AdminAccountsResponse,
  type AdminDeletionPreview,
  type LinkInfo,
  type NewInvitationResponse,
  type OnboardingResponse,
  type UserWorkspaceMode,
  type MeResponse,
  type TermsToAccept,
  type PageAccount,
  type PageAccountsResponse,
  type PinnedEntry,
  type ManagerRemoved,
  type ManagerRemovedResponse,
  type PeopleAnswer,
  type TileMark,
  type RefreshStatus,
  type ThemeFile,
  type TriggerOutcome,
  type WorkspaceStatus,
  type AccountSettingsResponse,
  type WakeResponse,
  hasPinnedWidget,
  type PinnedTile,
  type OwnLook,
} from './shared/index.ts';
import { withoutTile } from './folders.ts';
import { askedAgain, changesSent, changesWait, closeProposed, peopleAgain, visitBegins } from './tile/index.ts';
import { errorSentence, notThereSentence, notWoken, notWokenSentence, NOT_THERE, NOT_WOKEN, offlineSentence } from './error-sentence.ts';
import { errorText } from './i18n/errors.ts';
import { languageMeant, rememberLanguage, setLanguage, t, type Language } from './i18n/index.ts';
import { firstFree } from './layout.ts';
import { tilesNewOnBoard } from './new-tiles.ts';
import { type Told, toldText } from './i18n/said.ts';
import { toChat } from './parts/to-chat.ts';
import { heardPageBuild } from './page-build.ts';
import { hubFetch, hubGet, UnreachableError, whenBack } from './reach.ts';
import { errorFrom, HubError, RefusedError, send } from './request.ts';
import { canReach, isWaking, wakeFailure } from './rules/workspace.ts';
import { ask, closeStream, hear, kept, leaving, openStream, outcomeOf, outcomeThere, sendsBy, signedOut, streamOpen, type ProposedContents, type StreamHolder } from './server/index.ts';
import type { Connection } from './components/Connection.tsx';
import { askSigninOptions } from './signin-options.ts';
import { sentTheme, withLook } from './theme-file.ts';
import { wall } from './wall.ts';
import { loadPage } from './hooks.ts';

// What an error of the client's calls is and says: whoever calls the client gets it here too.
export { errorSentence, HubError, notWoken, notWokenSentence, offlineSentence, UnreachableError };
export { canReach, isWaking, wakeFailure };

/** `unknown` until the first answer; a local hub is always `signed-in`. */
type Auth = 'unknown' | 'signed-in' | 'signed-out';

/** Where the First steps card is shown from: its heading, the first step (the tiles, also once done), or its offer to connect an AI. */
export type FirstStepsPart = 'card' | 'tiles' | 'ai';

/** What went wrong in a tile's frame: it stopped (its document failed), or its script threw. */
export interface TileTrouble {
  stopped: boolean;
  message: string;
}

export interface ClientState {
  board: BoardResponse | null;
  loadError: string | null;
  connection: Connection;
  auth: Auth;
  /** The view asked for: the owner's own draft, or the published board. */
  view: BoardView;
  me: AccountUser | null;
  /** Loaded when the history panel is first opened, then kept current. */
  history: HistoryResponse | null;
  historyError: string | null;
  /** Server mode: the account's time zone; null until it is known or set. */
  timezone: string | null;
  /** Server mode: the user's background picture. */
  assets: AssetsResponse | null;
  /** A theme the Look panel shows before anything is sent. */
  themePreview: ThemeFile | null;
  /**
   * The look of the person's own (its name) that this page shows on their board to try it, until they
   * take it or go back; null while they try none. Nothing of it is stored: the page opened again shows
   * the board's own look.
   */
  tryingLook: string | null;
  /** A theme or layout sent from the page, shown until the board has it, or taken back if it fails. */
  pendingTheme: PendingEdit<ThemeFile> | null;
  pendingLayout: PendingEdit<PinnedEntry[]> | null;
  /** Why an edit from the page did not happen, or what the workspace said about one it made. */
  /** Read in the page's language when it is shown (Told). */
  editNotice: { edit: EditKind | 'data'; message: Told; tone?: 'info' } | null;
  /** Server mode: while the session acts for a page account, the person signed in. */
  actor: AccountUser | null;
  /** Server mode: the page accounts the person manages, once loaded. */
  pageAccounts: PageAccountsResponse | null;
  /** The page's own arrangement sent from the page (null: back to the board's order), until the board has it. */
  pendingPage: PendingEdit<PinnedTile[] | null> | null;
  /** Server mode, MCP: the apps the person let in and the board's address for them, once Apps with access was opened. */
  apps: AppGrantsResponse | null;
  /**
   * Server mode: the account's first visit and where its workspace is, loaded
   * with the board. The page shows nothing of the board before it is known.
   */
  onboarding: OnboardingResponse | null;
  /**
   * Server mode: /welcome is shown instead of the board, from the load that found the first visit
   * ahead until the person goes to the board; `connected` is the agent a sign-in on it connected,
   * which the page then says.
   */
  welcome: { connected: AgentName | null } | null;
  /** Server mode: the person who signed in is an administrator. */
  admin: boolean;
  /** Server mode, administrators: registration, the places and the invitations, loaded with the entry New accounts. */
  newAccounts: NewAccountsResponse | null;
  /** Server mode, administrators from their own board: every account and what waits about them, loaded with the entry Accounts. */
  adminAccounts: AdminAccountsResponse | null;
  /** Server mode: the confirmed address of the person who signed in, or null. */
  address: string | null;
  /** Server mode: this server's name in full addresses (`tilee.example`); null until `/api/me` has said it. */
  server: string | null;
  /**
   * Server mode: the person who signed in has not accepted the terms of use the server has now,
   * because there were none when the account was made (`new`) or they changed since (`changed`); null
   * otherwise, and on a server without terms.
   */
  terms: TermsToAccept | null;
  /** Server mode: how this account's workspace runs (`hub`, `provisioned`, or `byo`). */
  workspaceMode: UserWorkspaceMode | null;
  /** Server mode: whether mail is set up and what the sign-in page offers, once loaded. */
  mailOptions: SigninOptions | null;
  /** Server mode: the person's passkeys, loaded with the Passkeys tab. */
  passkeys: PasskeysResponse | null;
  /**
   * Server mode: the person's sign-ins through other services, loaded once the server is known to
   * offer such sign-ins, or for an account without a password; null until then.
   */
  identities: IdentityInfo[] | null;
  /** Server mode: the person who signed in has no password and confirms through a sign-in instead (`noPassword` of /api/me). */
  noPassword: boolean;
  /**
   * Server mode: an administrator switched the builder off for the person who signed in (`noBuilder`
   * of /api/me): no Builder tab, and nothing that only leads to the builder. Follows the `builder` event.
   */
  noBuilder: boolean;
  /**
   * After a sign-in with the password, the person's passkeys that no longer sign in here, for the
   * notice that says why; null when there are none, or once it is closed.
   */
  passkeyNotice: PasskeyInfo[] | null;
  /** The tiles that came onto the board since the page was loaded, until the person has seen them there (show-new-tiles.ts). */
  newTiles: readonly string[];
  /** The tile the board scrolls to and marks as soon as it stands there. */
  tileToShow: string | null;
  /**
   * The First steps card was asked for (the account menu, a sentence for an account without an AI):
   * the board shows it, at its top or at its offer to connect an AI, with the focus there.
   */
  firstStepsAsked: { part: FirstStepsPart; n: number } | null;
}

/** What an edit from the page changes: the layout, the look, or the page's arrangement. */
export type EditKind = 'layout' | 'theme' | 'page';

/** An edit on its way to the workspace. */
export interface PendingEdit<T> {
  value: T;
  /** Null until the hub has accepted it. */
  trigger: string | null;
  /** The runner wrote it; it stays until the board shows it. */
  written: boolean;
}

/** JSON with sorted keys, to compare what the page sent with what the board has now. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/** The look of the person's own that they are trying; null while they try none. */
export const triedLook = ({ board, tryingLook }: Pick<ClientState, 'board' | 'tryingLook'>): OwnLook | null => board?.looks?.find(({ name }) => name === tryingLook) ?? null;

/** The theme the board has or is about to have, as the person chose it: without a look they are only trying. */
export const chosenTheme = (state: ClientState): ThemeFile | undefined => state.themePreview ?? state.pendingTheme?.value ?? state.board?.theme;

/**
 * The board with a look that is being tried, as it was put together last. A look can be tried for
 * long, while an answer is being written and the state changes many times a second: the same board in
 * the same look stays the same object, and what draws it does not start over.
 */
let lastTried: { board: BoardResponse; look: OwnLook; next: BoardResponse } | null = null;

function boardTrying(board: BoardResponse, look: OwnLook): BoardResponse {
  if (lastTried?.board !== board || lastTried.look !== look) lastTried = { board, look, next: { ...board, theme: withLook(board.theme, look) } };
  return lastTried.next;
}

/**
 * The board as the page shows it: the owner's draft with the edits on their way, the theme the Look
 * panel previews, or the look the person is trying. The published view shows what was committed, and
 * nothing else.
 */
export function boardWithEdits(state: ClientState): BoardResponse | null {
  const board = state.board;
  if (!board || board.view === 'published') return board;
  const theme = chosenTheme(state) ?? board.theme;
  const pinned = state.pendingLayout?.value ?? board.board.pinned;
  const pending = state.pendingPage;
  let next = board;
  if (theme !== board.theme || pinned !== board.board.pinned || pending) {
    next = { ...board, theme, board: { ...board.board, pinned } };
    if (pending?.value === null) delete next.board.page;
    else if (pending) next.board.page = { pinned: pending.value };
  }
  const look = triedLook(state);
  return look && theme.look !== look.name ? boardTrying(next, look) : next;
}

/**
 * An edit from the page of this kind (the look, the layout, the page's arrangement) is on its way and
 * waits for the workspace's wake: the hub holds it until the runner has connected.
 */
export function editWaits(state: ClientState, edit: EditKind): boolean {
  const pending = edit === 'theme' ? state.pendingTheme : edit === 'page' ? state.pendingPage : state.pendingLayout;
  return pending !== null && pending.trigger === null && isWaking(state.board?.workspace);
}

/**
 * Why the account's workspace is not there although it is meant to be: the server is still making it,
 * could not make it, or the board waits for the one on the person's own computer. Null for one that
 * has connected before, and for a board on the hub.
 */
export function whyNotThere(state: ClientState): 'making' | 'failed' | 'waiting' | null {
  const workspace = state.board?.workspace;
  if (workspace?.online || workspace?.lastSeen) return null;
  if (state.workspaceMode === 'byo') return 'waiting';
  const setup = state.onboarding?.workspace.state;
  if (state.workspaceMode !== 'provisioned' || !setup || setup === 'ready') return null;
  return setup === 'failed' ? 'failed' : 'making';
}

/** Why there is no workspace to reach yet, in a sentence; null once it has connected before. */
export const neverConnected = (state: ClientState): string | null => notThereSentence(whyNotThere(state));

/** The board with these refreshes in place of what it has of them. */
function withRefreshes(board: BoardResponse, statuses: Record<string, RefreshStatus>): BoardResponse {
  const widgets = { ...board.widgets };
  for (const [name, refresh] of Object.entries(statuses)) {
    const widget = widgets[name];
    if (widget?.refresh) widgets[name] = { ...widget, refresh };
  }
  return { ...board, widgets };
}

/** After the runner wrote an edit, how long the page waits for the board to show it. */
const EDIT_SETTLE_MS = 15_000;

/** The time zone of this browser, or null when it does not say. */
export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** How long the board waits for a tile it is to scroll to. */
const SHOW_TILE_MS = 10_000;
/** Widget URLs are valid for 12 hours in server mode; fetch fresh ones well before. */
const URL_REFRESH_MS = 60 * 60 * 1000;
/**
 * The board is asked for once more after an event that a request may have missed (see #boardMoved); one
 * such follow-up starts at most this often. So a burst of events costs two requests, and a steady stream
 * of them (an agent that writes a tile's file again and again) not a steady stream of requests.
 */
const BOARD_AGAIN_MS = 1000;
/** Out of sight for this long, the page begins a new visit when it shows again: what others changed meanwhile is news. */
const NEW_VISIT_MS = 10 * 60 * 1000;
/** After the event stream was down, what the page holds beside what the person sees loads again within this time. */
const RESYNC_REST_MS = 2000;

/** An error kept in the state for a panel: the page's own sentence for its code, else its message as it is. */
function errorWords(error: unknown): string {
  if (error instanceof HubError && !error.own) return errorText(error.code, error.message) ?? error.message;
  return error instanceof Error ? error.message : String(error);
}

/** Hands `file` to the browser as a download named `name`; its address is let go a minute later. */
function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The answers of a step that asks for the password again: a 401 that says nothing of the session. */
const PASSWORD_STEP_REFUSALS = new Set(['bad_credentials', 'confirmation_required']);

// --- an account just deleted -------------------------------------------------------------

/** The handle of the account this page deleted, until the page loads again or someone signs in. */
let deletedAccount: string | null = null;

/** The account this page just deleted: the sign-in page says once that it was deleted. */
export function justDeleted(): string | null {
  return deletedAccount;
}

/** How the account's workspace runs, and whether it may have one of the server's. */
const pairing = kept('GET /api/me/workspace');

/** When a view loads again: always, in server mode only, or only where the page holds it already. */
type Reload = 'always' | 'server' | 'loaded';

/**
 * How a view loads: a GET of the hub's `path` whose answer is the state's value; or the client's own loader.
 * `event` is the event after which it loads again, `on` when; `resync` when a resync loads it again,
 * after the event stream was down (none: never).
 */
type Load = ({ path: string } | { load: 'loadHistory' }) & {
  event?: string;
  on?: Reload;
  resync?: Reload;
};

/** What the page loads, by its key in the state. A resync loads again what an event would have. */
const LOADS = {
  // The background picture, changed in this or another tab.
  assets: { path: '/api/assets', event: 'assets', on: 'always', resync: 'server' },
  // Changes of tiles proposed, taken over or answered, here or in another tab; a tile that changed since moves them too (#proposedMoved).
  history: { load: 'loadHistory', event: 'history', on: 'loaded', resync: 'loaded' },
  // Its earlier contents: a `data` event of that tile loads them again.
  // The model settings, changed in the settings or with a chat command.
  pageAccounts: { path: '/api/page-accounts' },
} satisfies { [K in keyof ClientState]?: Load };

type LoadKey = keyof typeof LOADS;
const LOAD: Readonly<Record<LoadKey, Load>> = LOADS;
const LOAD_KEYS = Object.keys(LOAD) as LoadKey[];

/** The client's state before anything is known: at the page's start, and after signing out. */
function firstState(): ClientState {
  return {
    board: null,
    loadError: null,
    connection: 'connecting',
    auth: 'unknown',
    view: 'draft',
    me: null,
    history: null,
    historyError: null,
    timezone: null,
    assets: null,
    themePreview: null,
    tryingLook: null,
    pendingTheme: null,
    pendingLayout: null,
    editNotice: null,
    actor: null,
    pageAccounts: null,
    pendingPage: null,
    apps: null,
    onboarding: null,
    welcome: null,
    admin: false,
    newAccounts: null,
    adminAccounts: null,
    address: null,
    server: null,
    terms: null,
    workspaceMode: null,
    mailOptions: null,
    passkeys: null,
    identities: null,
    noPassword: false,
    noBuilder: false,
    passkeyNotice: null,
    newTiles: [],
    tileToShow: null,
    firstStepsAsked: null,
  };
}


export class BoardClient {
  #state: ClientState = firstState();
  readonly #listeners = new Set<() => void>();
  /** This load has opened the chat by itself once, for the first visit. */
  #firstChatTaken = false;
  /** This load has decided whether /welcome is shown: only the first answer does. */
  #welcomeDecided = false;
  /** The wait before the second half of a resync (#resyncRest). */
  #restSoon: number | undefined;
  #urlTimer: number | undefined;
  #boardRequest = 0;
  /** The next answer for the person's own board begins a visit and is asked what others changed; never a wall's (wall.ts). */
  #visitDue = !wall;
  #hiddenSince: number | null = null;
  /** When this page last ran, by a look each minute: a gap is the computer's sleep, which no page is told of. */
  #ranAt = Date.now();
  #ranLook: number | undefined;
  /** The refreshes the stream told of since the last request for the board began: its answer may be older than they are. */
  #refreshedSince: Record<string, RefreshStatus> = {};
  /**
   * How many other events changed the board so far: those that say it is another one (#boardMoved), and
   * those that changed `state.board` in place (a widget's revision, the workspace). An answer of
   * `refreshBoard` replaces the whole board, so one whose request began before such an event may not
   * have it: the board is asked for once more (#askBoardAgain).
   */
  #boardHeard = 0;
  /** How many of them the last answer is known to have. */
  #boardHas = 0;
  /** The newest request for the board has no outcome yet; when it began. */
  #boardAsking = false;
  #boardAskedAt = 0;
  /** How many requests for the board failed since the last answer. */
  #boardFailed = 0;
  #boardAgain: number | undefined;
  /** When the last follow-up began. */
  #boardAgainAt = 0;
  #running = false;

  constructor() {
    sendsBy((method, url, body, again) => this.#call(method, url, body, again));
    this.#hears();
    // It says how the workspace runs as soon as that is another way.
    pairing.subscribe(() => {
      const mode = pairing.get().value?.mode;
      if (mode && mode !== this.#state.workspaceMode) this.#set({ workspaceMode: mode });
    });
  }

  // --- store protocol for useSyncExternalStore -------------------------------------------

  readonly getState = (): ClientState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<ClientState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of [...this.#listeners]) listener();
  }

  get #server(): boolean {
    return this.#state.board?.mode === 'server';
  }

  // --- lifecycle -------------------------------------------------------------------------

  start(): void {
    if (this.#running) return;
    this.#running = true;
    // The event stream opens once the board has loaded: before that the user may not be signed in.
    void this.refreshBoard();
    this.#ranAt = Date.now();
    this.#ranLook = window.setInterval(() => {
      if (this.#sleptLong() && this.#state.auth === 'signed-in') void this.refreshBoard();
    }, 60_000);
    this.#hiddenSince = document.visibilityState === 'visible' ? null : Date.now();
    document.addEventListener('visibilitychange', this.#onVisibility);
  }

  stop(): void {
    this.#running = false;
    window.clearTimeout(this.#urlTimer);
    window.clearTimeout(this.#boardAgain);
    window.clearInterval(this.#ranLook);
    document.removeEventListener('visibilitychange', this.#onVisibility);
    window.clearTimeout(this.#restSoon);
    closeStream();
  }

  /** The tab shows again: after a while out of sight, what others changed meanwhile is news. */
  readonly #onVisibility = (): void => {
    if (document.visibilityState !== 'visible') {
      this.#hiddenSince ??= Date.now();
      return;
    }
    const away = this.#hiddenSince === null ? 0 : Date.now() - this.#hiddenSince;
    this.#hiddenSince = null;
    if (!wall && away >= NEW_VISIT_MS) {
      this.#visitDue = true;
      if (this.#state.auth === 'signed-in') void this.refreshBoard();
    }
  };

  /** Whether the computer slept for long since the last look; what others changed meanwhile is news, as after a while out of sight. */
  #sleptLong(): boolean {
    const now = Date.now();
    const slept = !wall && now - this.#ranAt >= NEW_VISIT_MS;
    this.#ranAt = now;
    if (slept) this.#visitDue = true;
    return slept;
  }

  /**
   * A wall found that the hub answers while its stream is gone, or may be dead without the browser
   * knowing (Wall.tsx): the stream opens anew, or the board that never came is asked for again.
   */
  readonly reconnect = (): void => {
    if (!this.#running) return;
    if (this.#state.auth === 'unknown') return void this.refreshBoard();
    this.#set({ connection: 'reconnecting' });
    this.#connect();
  };

  #connect(): void {
    if (this.#running && this.#state.auth !== 'signed-out') openStream(this.#stream);
  }

  readonly #stream: StreamHolder = {
    up: (again) => {
      this.#set({ connection: 'live' });
      // Anything may have changed while the stream was down, also before it was ever up.
      if (again) return this.#resync();
      // The first time the stream is up: what the hub said between the page's first reads and now
      // went past it. The board changes the most then (the page's own first requests make the
      // hub tell it), and so does the data its tiles read. The rest loads again with the next event.
      void this.refreshBoard();
    },
    down: (connection) => this.#set({ connection }),
    // Asking for the board tells whether the hub is down or the session ended (signed out elsewhere, or a new
    // password): a 401 shows the sign-in page, and only a client that is still signed in reconnects.
    stillWanted: async () => {
      await this.refreshBoard();
      return this.#running && this.#state.auth === 'signed-in';
    },
  };

  /** What the hub says as it happens. */
  #hears(): void {
    // Which build of the page the hub serves (page-build.ts).
    hear<{ id: string }>('build', ({ id }) => heardPageBuild(id));
    hear('board', () => {
      this.#boardMoved();
    });
    hear<{ name: string; revision: string; view?: BoardView }>('widget', ({ name, revision, view }) => {
      const board = this.#state.board;
      if (view !== undefined && view !== board?.view) return;
      const widget = board?.widgets[name];
      if (!board || !widget || widget.revision === revision) return;
      this.#boardHeard++;
      this.#set({ board: { ...board, widgets: { ...board.widgets, [name]: { ...widget, revision } } } });
    });
    hear<WorkspaceStatus>('workspace', (workspace) => {
      this.#setWorkspace(workspace);
    });
    hear<{ widgets: Record<string, RefreshStatus> }>('refresh', ({ widgets: statuses }) => {
      Object.assign(this.#refreshedSince, statuses);
      const board = this.#state.board;
      if (board) this.#set({ board: withRefreshes(board, statuses) });
    });
    hear<TriggerOutcome>('trigger', (outcome) => this.#settleTrigger(outcome));

    // Sharing.
    hear('shared', () => {
      this.#boardMoved();
    });
    // Something of a tile that knows its people changed; the marks alone are the tile's matter.
    hear<{ key?: string; marks?: TileMark[] }>('people', ({ key, marks }) => {
      if (key !== undefined && marks) return;
      this.#boardMoved();
    });
    hear<{ ref: string; revision: string }>('shared-widget', ({ ref, revision }) => {
      const board = this.#state.board;
      const widget = board?.widgets[ref];
      if (!board || !widget) return;
      this.#boardHeard++;
      this.#set({ board: { ...board, widgets: { ...board.widgets, [ref]: { ...widget, revision } } } });
    });

    // The board says which tiles have instructions for the assistant.
    hear('playbooks', () => this.#boardMoved());

    // The Now zone, as data: the board carries it.
    hear('now', () => this.#boardMoved());
    // A connector was made, removed, connected or went away, or its tiles, their yes or its secrets
    // changed, and with it the board's word on the tiles that run there.
    hear('connectors', () => {
      if (Object.values(this.#state.board?.widgets ?? {}).some((w) => w.runsAt)) this.#boardMoved();
    });
    // The first visit and the workspace; for administrators, new accounts and the accounts.
    hear<OnboardingResponse>('onboarding', (view) => {
      this.#onboardingHeard++;
      this.#onboardingEvent(view);
    });
    hear('invitations', () => this.#reloadAdmin());
    // An administrator switched the builder of the person signed in off or on.
    hear('builder', () => void this.#builderChanged());
    // The library and the gallery: an entry was offered or withdrawn, or one of the account's
    // prepared copies changed.
    // The views that an event only loads again.
    for (const key of LOAD_KEYS) {
      const { event, on: when } = LOAD[key];
      if (event)
        hear(event, () => {
          if (this.#due(key, when)) void this.#load(key);
        });
    }
  }

  /** Whether a view loads again now, by its word in LOADS. */
  #due(key: LoadKey, when: Reload | undefined): boolean {
    return when === 'always' || (when === 'server' && this.#server) || (when === 'loaded' && Boolean(this.#state[key]));
  }

  /** Loads a view of LOADS. Until a GET works the view shows "Loading…" or what it had; the next event or resync tries again. */
  async #load(key: LoadKey): Promise<void> {
    const load = LOAD[key];
    if ('load' in load) return this[load.load]();
    try {
      this.#set({ [key]: await this.#call<unknown>('GET', load.path) } as Partial<ClientState>);
    } catch {
      // The view says so by showing nothing new.
    }
  }

  /**
   * Loads again what may have changed while the stream was down. At once what the person may have
   * before them: the board, what its tiles read, the chats, and the views they opened. What every page
   * holds besides follows after a moment (#resyncRest): many pages come back together after a restart,
   * and each one's board should not wait behind what the others hold.
   */
  #resync(): void {
    // The stream is back before the next look, and the board that is loaded now begins the visit.
    this.#sleptLong();
    void this.refreshBoard();
    for (const key of LOAD_KEYS) if (LOAD[key].resync === 'loaded' && this.#due(key, 'loaded')) void this.#load(key);
    this.#reloadAdmin();
    window.clearTimeout(this.#restSoon);
    this.#restSoon = window.setTimeout(() => this.#resyncRest(), Math.random() * RESYNC_REST_MS);
  }

  /** The other half of #resync: what every page of the server keeps current, whether the person looks at it or not. */
  #resyncRest(): void {
    for (const key of LOAD_KEYS) if (LOAD[key].resync !== 'loaded' && this.#due(key, LOAD[key].resync)) void this.#load(key);
    if (this.#server) void this.#builderChanged();
    if (this.#server) void this.loadOnboarding();
  }

  /** Says something about a tile over the board, where a refused edit is said too. */
  say(message: Told, tone?: 'info'): void {
    this.#set({ editNotice: { edit: 'data', message, ...(tone && { tone }) } });
  }

  /** The hub told somebody else on this page that it does not know this browser any more. */
  sessionOver(): void {
    this.#signedOut();
  }

  /** The session ended or never existed: forget everything that belongs to the user. */
  #signedOut(): void {
    window.clearTimeout(this.#restSoon);
    window.clearTimeout(this.#urlTimer);
    window.clearTimeout(this.#boardAgain);
    this.#set({ ...firstState(), auth: 'signed-out' });
    signedOut();
    this.#visitDue = !wall;
    this.#welcomeDecided = false;
    this.#firstChatTaken = false;
  }

  // --- board -----------------------------------------------------------------------------

  /** Shows the board so from here on, until the hub's next answer. */
  showBoard(board: BoardResponse): void {
    this.#set({ board });
  }

  async refreshBoard(): Promise<void> {
    const request = ++this.#boardRequest;
    this.#boardAsking = true;
    this.#boardAskedAt = Date.now();
    this.#refreshedSince = {};
    const view = this.#state.view;
    // This answer is the newest word on everything an event changed before the request began.
    const heard = this.#boardHeard;
    const visit = this.#visitDue && view === 'draft';
    window.clearTimeout(this.#boardAgain);
    try {
      // While the server restarts this waits quietly; the banner says so (reach.ts).
      const res = await hubGet(`/api/board${view === 'published' ? '?view=published' : visit ? '?visit=1' : ''}`, { headers: { Accept: 'application/json' } });
      if (res.status === 401) {
        if (request === this.#boardRequest) this.#signedOut();
        return;
      }
      if (!res.ok) throw await errorFrom(res);
      const answer = (await res.json()) as BoardResponse;
      if (request !== this.#boardRequest) return;
      const board = withRefreshes(answer, this.#refreshedSince);
      const firstLoad = this.#state.auth !== 'signed-in';
      const newTiles = tilesNewOnBoard(this.#state.board, board, this.#state.newTiles);
      // A look that the board wears by now, or no longer has, is not being tried any more.
      const tried = triedLook({ board, tryingLook: this.#state.tryingLook });
      const tryingLook = tried && tried.name !== board.theme.look ? tried.name : null;
      this.#set({ board, tryingLook, loadError: null, auth: 'signed-in', newTiles });
      if (visit) {
        this.#visitDue = false;
        visitBegins(board);
      }
      this.#boardHas = heard;
      this.#boardFailed = 0;
      // An event that changed the board while this answer was on its way may be missing from it: ask once more.
      if (this.#boardHas !== this.#boardHeard) this.#askBoardAgain();
      this.#reconcileEdits();
      if (firstLoad || !streamOpen()) this.#connect();
      if (board.mode === 'server') {
        if (firstLoad || !this.#state.assets) void this.loadAssets();
        if (!this.#state.me) void this.#loadMe();
        if (firstLoad || !this.#state.onboarding) void this.loadOnboarding();
        window.clearTimeout(this.#urlTimer);
        this.#urlTimer = window.setTimeout(() => void this.refreshBoard(), URL_REFRESH_MS);
      }
    } catch (error) {
      if (request === this.#boardRequest) {
        this.#set({ loadError: errorWords(error) });
        this.#boardFailed++;
        // What the events told of is still to come, and no later event may say so again.
        if (this.#boardHas !== this.#boardHeard) this.#askBoardAgain();
      }
    } finally {
      if (request === this.#boardRequest) this.#boardAsking = false;
    }
  }

  /**
   * The hub said that the board is another one: it is asked for until an answer has what this event told
   * of. At once for a single event; one that comes while a request is on its way, or less than
   * BOARD_AGAIN_MS after one began, is a follow-up, and one follow-up is for all that came until then.
   * What the person does themselves calls refreshBoard, which waits for nothing.
   */
  #boardMoved(): void {
    this.#boardHeard++;
    // The request on its way asks once more when it has its outcome.
    if (this.#boardAsking) return;
    if (Date.now() - this.#boardAskedAt < BOARD_AGAIN_MS) this.#askBoardAgain();
    else void this.refreshBoard();
  }

  /**
   * A follow-up: at once, unless the last one began less than BOARD_AGAIN_MS ago. After a failure the
   * pause is twice as long, and twice that after the next, up to about a minute.
   */
  #askBoardAgain(): void {
    window.clearTimeout(this.#boardAgain);
    this.#boardAgain = window.setTimeout(
      () => {
        this.#boardAgainAt = Date.now();
        void this.refreshBoard();
      },
      Math.max(0, this.#boardAgainAt + BOARD_AGAIN_MS * 2 ** Math.min(this.#boardFailed, 6) - Date.now()),
    );
  }

  /** Server mode: show the owner's draft (the default) or the published board. */
  setView(view: BoardView): void {
    if (view === this.#state.view) return;
    this.#set({ view, tryingLook: null });
    void this.refreshBoard();
  }

  // --- account ---------------------------------------------------------------------------

  async #loadMe(): Promise<void> {
    try {
      const { user, timezone, actor, admin, language: chosen, address, server, workspaceMode, terms, noPassword, noBuilder, otherServers } = await send<MeResponse>('GET', '/api/me');
      this.#set({ me: user, timezone, actor: actor ?? null, admin: admin === true, address: address ?? null, server: server ?? null, terms: terms ?? null, workspaceMode: workspaceMode ?? null, noPassword: noPassword === true });
      this.#set({ noBuilder: noBuilder === true });
      if (otherServers) void kept('GET /api/other-servers').load();
      // Whether mail is set up, for the account menu's address; the sign-ins through other services
      // where the server offers them, or where the account has nothing else to confirm with.
      void this.signinOptions().then(
        (mailOptions) => {
          this.#set({ mailOptions });
          if ((mailOptions.providers?.length ?? 0) > 0 || noPassword) void this.loadIdentities().catch(() => {});
        },
        () => {},
      );
      // The account's language; while it has none, the page's (this browser's choice, else its
      // languages) is saved to it the first time a page learns it: the one it should be in, also when
      // the German texts did not come and it is in English for now. The hub saves it only while the
      // account still has none, and answers the one it has: one set meanwhile stays, and is shown.
      if (chosen) setLanguage(chosen);
      else
        void this.#call<MeResponse>('PUT', '/api/me', { language: languageMeant(), ifNone: true }).then(
          (now) => {
            if (now.language) setLanguage(now.language);
          },
          () => {},
        );
      // On first sign-in the time zone is unset: this browser's is the best guess.
      const guess = browserTimeZone();
      if (timezone === null && guess) void this.setTimezone(guess).catch(() => {});
    } catch {
      // The menu shows the handle until this works.
    }
  }

  /** The `builder` event: an administrator switched the person's builder off or on. */
  async #builderChanged(): Promise<void> {
    try {
      const { noBuilder } = await send<MeResponse>('GET', '/api/me');
      this.#set({ noBuilder: noBuilder === true });
    } catch {
      // The next load of the page says it.
    }
  }

  /**
   * The switch of the settings: the page changes at once, the choice is kept in this browser, and in
   * server mode it is saved to the account. In local mode the browser keeps it alone.
   */
  async chooseLanguage(next: Language): Promise<void> {
    rememberLanguage(next);
    setLanguage(next);
    if (this.#state.board?.mode === 'server') await this.#call<MeResponse>('PUT', '/api/me', { language: next });
  }

  /** The workspace as the hub says it is now, wherever the page keeps it. */
  #setWorkspace(workspace: WorkspaceStatus): void {
    const { board, history } = this.#state;
    if (board) this.#boardHeard++;
    this.#set({
      board: board ? { ...board, workspace } : board,
      history: history ? { ...history, workspace } : history,
    });
  }

  /**
   * "Try again" after a wake that failed. The hub answers at once; what follows comes as `workspace`
   * events, which may also come before this answer, so the answer's state is not put over them.
   */
  async wakeWorkspace(): Promise<void> {
    await this.#call<WakeResponse>('POST', '/api/wake');
  }

  /**
   * The account lets its workspace sleep, or switches that off; switched off, a sleeping one wakes.
   * Only the choice is taken from the answer: where the workspace is comes as `workspace` events.
   */
  async setSleep(on: boolean): Promise<void> {
    const answer = await this.#call<AccountSettingsResponse>('PATCH', '/api/account', { sleep: on });
    const current = this.#state.board?.workspace;
    const sleep = current?.sleep ?? answer.workspace.sleep;
    if (current && sleep) this.#setWorkspace({ ...current, sleep: { ...sleep, on: answer.sleep } });
  }

  /** Sets the account's time zone, which the schedules of routines use. */
  async setTimezone(timezone: string): Promise<void> {
    const me = await this.#call<MeResponse>('PUT', '/api/me', { timezone });
    this.#set({ me: me.user, timezone: me.timezone });
    const routines = kept('GET /api/routines');
    if (routines.get().value) void routines.load();
  }

  async #signedIn(user: AccountUser): Promise<void> {
    deletedAccount = null;
    // Another account may have been signed in here before: its first visit is not this one's.
    this.#visitDue = !wall;
    this.#welcomeDecided = false;
    this.#firstChatTaken = false;
    this.#set({ me: user, auth: 'unknown', view: 'draft', onboarding: null, welcome: null, admin: false, noBuilder: false, newAccounts: null, adminAccounts: null, terms: null, workspaceMode: null });
    await this.refreshBoard();
    void this.#loadMe();
  }

  /**
   * `login` is a handle or an e-mail address. Where the server has passkeys (`passkeys`, from the
   * sign-in page's options), the person's passkeys that no longer sign in here are looked up
   * afterwards, for the notice that says why.
   */
  async signIn(login: string, password: string, passkeys = false): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/session', { login, password });
    await this.#signedIn(user);
    if (passkeys) void this.#passkeysThatNoLongerFit();
  }

  async #passkeysThatNoLongerFit(): Promise<void> {
    try {
      const unfit = (await this.loadPasskeys()).passkeys.filter((passkey) => !passkey.fits);
      if (unfit.length > 0) this.#set({ passkeyNotice: unfit });
    } catch {
      // Nothing to say then; the settings show it when they open.
    }
  }

  /** Closes the notice of the passkeys that no longer sign in here. */
  closePasskeyNotice(): void {
    this.#set({ passkeyNotice: null });
  }

  // --- passkeys --------------------------------------------------------------------------

  /**
   * A challenge for a passkey sign-in, carried by this browser's cookie (the same one again while it
   * has time left); the options for the browser, and when the challenge ends.
   */
  async passkeySignInOptions(): Promise<{ options: Record<string, unknown>; expiresAt: number }> {
    const answer = await send<PasskeyOptionsResponse>('POST', '/api/signin/passkey/options', undefined, false);
    const expiresAt = Date.parse(answer.expiresAt ?? '');
    return { options: answer.options, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 4 * 60_000 };
  }

  /** Signs in with what the browser's passkey answered. */
  async passkeySignIn(response: unknown): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/signin/passkey', { response }, false);
    await this.#signedIn(user);
  }

  async loadPasskeys(): Promise<PasskeysResponse> {
    const list = await this.#call<PasskeysResponse>('GET', '/api/passkeys');
    this.#set({ passkeys: list });
    return list;
  }

  /**
   * The password again, then the options for the browser. Sent as the address path's password
   * is: a wrong password (401 `bad_credentials`) is said on the page and signs nobody out.
   */
  async passkeyRegistrationOptions(password: string): Promise<Record<string, unknown>> {
    return (await send<PasskeyOptionsResponse>('POST', '/api/passkeys/registration', { password }, false)).options;
  }

  async addPasskey(name: string, response: unknown): Promise<PasskeyInfo> {
    const { passkey } = await this.#call<{ passkey: PasskeyInfo }>('POST', '/api/passkeys', { name, response }, false);
    void this.loadPasskeys().catch(() => {});
    return passkey;
  }

  async renamePasskey(id: string, name: string): Promise<void> {
    await this.#call<{ passkey: PasskeyInfo }>('PATCH', `/api/passkeys/${encodeURIComponent(id)}`, { name });
    void this.loadPasskeys().catch(() => {});
  }

  async removePasskey(id: string): Promise<void> {
    await this.#call('DELETE', `/api/passkeys/${encodeURIComponent(id)}`);
    const list = this.#state.passkeys;
    if (list) this.#set({ passkeys: { ...list, passkeys: list.passkeys.filter((passkey) => passkey.id !== id) } });
    void this.loadPasskeys().catch(() => {});
  }

  // --- sign-in through another service ---------------------------------------------------

  /**
   * Starts a sign-in through `provider`, from the sign-in page, the sign-up or an invitation's page
   * (`invite`): the provider's address, which the page goes to. The flow's cookie came with it.
   */
  async startProviderSignIn(provider: string, invite?: string): Promise<string> {
    const body = invite === undefined ? { purpose: 'signin' } : { purpose: 'signin', invite };
    return (await send<OidcStartResponse>('POST', `/api/signin/oidc/${encodeURIComponent(provider)}`, body, false)).url;
  }

  /** The sign-in through another service that waits in this browser for its account; null when none waits. */
  async signupIdentity(): Promise<SignupIdentityResponse | null> {
    try {
      return await send<SignupIdentityResponse>('GET', '/api/signup/identity');
    } catch (error) {
      if (error instanceof HubError && (error.code === 'no_identity' || error.code === 'oidc_off')) return null;
      throw error;
    }
  }

  // --- apps with access (MCP) -------------------------------------------------------------

  /**
   * What the consent page shows for an app's request: `query` is the page's own query string as the
   * app sent it, without its "?", passed on unchanged. A request the hub cannot ask about is an
   * answer too (`ok: false`), not an error.
   */
  async authorizationView(query: string): Promise<AuthorizationView> {
    return this.#call<AuthorizationView>('GET', `/api/oauth/authorization?${query}`);
  }

  /**
   * The person's answer to an app's request, with the password again (or none, after a confirmation
   * through a sign-in): where the browser goes next, back to the app. Sent once: a POST that may have
   * arrived is not sent again. A wrong password (401 `bad_credentials`) signs nobody out.
   */
  async decideAuthorization(decision: AuthorizationDecision): Promise<AuthorizationAnswer> {
    return this.#call<AuthorizationAnswer>('POST', '/api/oauth/authorization', decision, false);
  }

  async loadAppGrants(): Promise<AppGrantsResponse> {
    const apps = await this.#call<AppGrantsResponse>('GET', '/api/oauth/grants');
    this.#set({ apps });
    return apps;
  }

  /** Ends an app's access at once: its tokens stop working. */
  async removeAppGrant(id: string): Promise<void> {
    await this.#call('DELETE', `/api/oauth/grants/${encodeURIComponent(id)}`);
    const apps = this.#state.apps;
    if (apps) this.#set({ apps: { ...apps, grants: apps.grants.filter((grant) => grant.id !== id) } });
    void this.loadAppGrants().catch(() => {});
  }

  async loadIdentities(): Promise<IdentityInfo[]> {
    const { identities } = await this.#call<IdentitiesResponse>('GET', '/api/me/identities');
    this.#set({ identities });
    return identities;
  }

  /**
   * Adding a sign-in through `provider`: the password again (none for an account without one, which
   * confirmed first), then the provider's address, which the page goes to. A wrong password (401
   * `bad_credentials`) is said on the page and signs nobody out.
   */
  async addIdentity(provider: string, password: string): Promise<string> {
    return (await this.#call<OidcStartResponse>('POST', `/api/me/identities/${encodeURIComponent(provider)}`, { password }, false)).url;
  }

  async removeIdentity(id: string): Promise<void> {
    await this.#call('DELETE', `/api/me/identities/${encodeURIComponent(id)}`);
    const list = this.#state.identities;
    if (list) this.#set({ identities: list.filter((identity) => identity.id !== id) });
    void this.loadIdentities().catch(() => {});
  }

  /**
   * An account without a password confirms through `provider` where the password is asked again:
   * the provider's address, which the page goes to; the hub sends the person back to `back`'s place.
   */
  async confirmWith(provider: string, back: ConfirmReturn): Promise<string> {
    return (await this.#call<OidcStartResponse>('POST', `/api/me/confirm/${encodeURIComponent(provider)}`, { return: back }, false)).url;
  }

  // --- deleting an account ---------------------------------------------------------------

  /**
   * The person's own account, with the password and the handle typed again; `pageAccounts` names the
   * page accounts whose last manager the person is, which go with it. Sent as the passkeys' password
   * step is: a wrong password (401 `bad_credentials`) is said in the form and signs nobody out. Once
   * it went, the page is signed out, and the sign-in page says so once (justDeleted).
   */
  async deleteAccount(password: string, handle: string, pageAccounts: readonly string[]): Promise<void> {
    await send<{ deleted: true }>('DELETE', '/api/me', { password, handle, pageAccounts }, false);
    deletedAccount = handle;
    this.#signedOut();
  }

  /** A page account whose only manager the person is, alone, with the password and its handle typed again. */
  async deletePageAccount(account: string, password: string, handle: string): Promise<void> {
    await send<{ deleted: true }>('DELETE', `/api/page-accounts/${encodeURIComponent(account)}`, { password, handle }, false);
    await this.loadPageAccounts();
  }


  // --- a workspace on the server ---------------------------------------------------------

  async requestManagedWorkspace(): Promise<void> {
    await this.#call<{ ok: true; mode: UserWorkspaceMode }>('POST', '/api/me/workspace/request-managed', {}, false);
    this.#set({ workspaceMode: 'provisioned' });
    void pairing.load();
    void this.loadOnboarding().catch(() => {});
  }

  // --- mail and codes --------------------------------------------------------------------

  /** What the pages without a session are offered: addresses, codes, the operator's texts, registration. */
  signinOptions(): Promise<SigninOptions> {
    return askSigninOptions();
  }

  /**
   * The hash of the terms of use the server has now, which an acceptance sends
   * back, so that the hub keeps the text the page showed or nothing.
   */
  async termsHash(): Promise<string> {
    return (await send<TermsResponse>('GET', '/api/terms')).hash;
  }

  /** The terms of use as the server has them now: their text, and the hash an acceptance sends back. */
  terms(): Promise<TermsResponse> {
    return send<TermsResponse>('GET', '/api/terms');
  }

  /** Asks for a code to `address`; its mail is in the page's language. */
  startCode(body: { purpose: 'signup'; invite?: string; address: string } | { purpose: 'reset'; address: string }): Promise<CodeStarted> {
    return send<CodeStarted>('POST', '/api/codes', { ...body, language: languageMeant() });
  }

  /** The code this browser holds, so that a reloaded page goes on; null when it holds none. */
  async currentCode(): Promise<CodeCurrent | null> {
    try {
      return await send<CodeCurrent>('GET', '/api/codes/current');
    } catch (error) {
      if (error instanceof HubError && error.status === 404) return null;
      throw error;
    }
  }

  resendCode(): Promise<CodeResent> {
    return send<CodeResent>('POST', '/api/codes/current/resend');
  }

  verifyCode(code: string): Promise<CodeVerified> {
    return send<CodeVerified>('POST', '/api/codes/current/verify', { code });
  }

  async endCode(): Promise<void> {
    await send('DELETE', '/api/codes/current');
  }

  checkHandle(handle: string): Promise<HandleCheck> {
    return send<HandleCheck>('GET', `/api/signup/handle?handle=${encodeURIComponent(handle)}`);
  }

  /**
   * The account, after the right code; the new account gets the page's language. `terms`
   * is the ticked box of the terms of use, sent only where the page showed it: the hash of the text
   * the page has (termsHash).
   */
  async signUp(account: { handle: string; name: string; password?: string; terms?: string }): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/signup', { ...account, language: languageMeant() });
    await this.#signedIn(user);
  }

  /** A new password after the right code; this browser is signed in. */
  async setNewPassword(password: string): Promise<void> {
    const { user } = await send<MeResponse>('POST', '/api/password-reset', { password });
    await this.#signedIn(user);
  }

  /** The password, then a code to the new address. */
  startAddress(address: string, password: string): Promise<AddressStarted> {
    return send<AddressStarted>('POST', '/api/me/address', { address, password, language: languageMeant() });
  }

  resendAddress(): Promise<CodeResent> {
    return send<CodeResent>('POST', '/api/me/address/resend');
  }

  /**
   * The person who signed in accepts the terms of use whose hash the page has (termsHash), from the
   * board's notice; theirs, also while the session acts for a page account. 409 `terms_changed` where
   * the server has another text now.
   */
  async acceptTerms(hash: string): Promise<void> {
    const { terms } = await this.#call<MeResponse>('POST', '/api/me/terms', { terms: hash });
    this.#set({ terms: terms ?? null });
  }

  async verifyAddress(code: string): Promise<string> {
    const { address } = await send<{ address: string }>('POST', '/api/me/address/verify', { code });
    this.#set({ address });
    return address;
  }

  async signOut(): Promise<void> {
    await leaving();
    try {
      await send('DELETE', '/api/session');
    } finally {
      this.#signedOut();
    }
  }

  inviteInfo(code: string): Promise<LinkInfo> {
    return send<LinkInfo>('GET', `/api/invites/${encodeURIComponent(code)}`);
  }

  /** `terms` as for signUp. */
  async acceptInvite(code: string, account: { handle: string; name: string; password?: string; terms?: string }): Promise<void> {
    // The new account gets the language its invitation's page was in.
    const { user } = await send<MeResponse>('POST', `/api/invites/${encodeURIComponent(code)}/accept`, { ...account, language: languageMeant() });
    await this.#signedIn(user);
  }

  resetInfo(code: string): Promise<LinkInfo> {
    return send<LinkInfo>('GET', `/api/password-resets/${encodeURIComponent(code)}`);
  }

  async resetPassword(code: string, password: string): Promise<void> {
    const { user } = await send<MeResponse>('POST', `/api/password-resets/${encodeURIComponent(code)}`, { password });
    await this.#signedIn(user);
  }

  // --- the board's history ---------------------------------------------------------------

  async loadHistory(): Promise<void> {
    try {
      const history = await send<HistoryResponse>('GET', '/api/history');
      this.#set({ history, historyError: null });
    } catch (error) {
      if (error instanceof HubError && error.status === 401) this.#signedOut();
      else this.#set({ historyError: errorWords(error) });
    }
  }

  // --- changes of tiles that the assistant proposed ----------------------------------------

  /**
   * The assistant reads it once more, in fixed words that quote nothing of what was read. What a routine
   * proposed, the routine reads again; else the chat it came from does, or the assistant's when that one
   * is gone. The chat then shows it.
   */
  async askProposedAgain({ id, tile, conversation, routine }: ProposedContents): Promise<void> {
    if (routine) await ask('POST /api/routines/{id}/run', { id: routine });
    const isThere = conversationMode(conversation) === 'assistant' && kept('GET /api/chat/tiles').get().value?.tileChats.some((chat) => chat.conversation === conversation);
    const at = !routine && isThere ? conversation : 'assistant';
    if (!routine) await toChat.send(askedAgain(tile), at);
    await closeProposed(id, 'again');
    toChat.open(at);
  }

  /** An outcome from the workspace, for what a connect script or an edit of the board waits for. */
  #settleTrigger(outcome: TriggerOutcome): void {
    if (outcome.type === 'board-edit') this.#editAnswered(outcome);
  }

  // --- editing the board from the page ---------------------------------------------------

  /** Shows a theme at once, before anything is sent; null goes back to the board's own. */
  previewTheme(theme: ThemeFile | null): void {
    this.#set({ themePreview: theme, ...(theme && { tryingLook: null }) });
  }

  /**
   * Shows a look of the person's own on their board, on this page only: nothing is sent, and the board
   * keeps the look it has. Null goes back to that one; `saveTheme` with the theme that shows takes it.
   */
  tryLook(name: string | null): void {
    if (name !== null) this.setView('draft');
    if (name !== this.#state.tryingLook) this.#set({ tryingLook: name });
  }

  /** Sends a theme; the board shows it until the runner has written it, or goes back if it fails. */
  saveTheme(theme: ThemeFile): Promise<void> {
    return this.#sendEdit('theme', theme, '/api/theme', sentTheme(theme));
  }

  /** Removes a look of the person's own; a board that wears it shows the look below it. Rejects with the reason it was not done. */
  async removeLook(name: string): Promise<void> {
    const { trigger, outcome: done } = await this.#call<{ trigger: string; outcome?: TriggerOutcome }>('DELETE', `/api/looks/${encodeURIComponent(name)}`);
    const outcome = done ?? (await outcomeOf(trigger));
    if (!outcome) throw new RefusedError(t('There was no answer. Look at the list: it shows what is stored.'));
    if (!outcome.ok) throw new RefusedError(outcome.message || t('It could not be removed.'), outcome.message ? (outcome.messageSaid ?? null) : null);
    await this.refreshBoard();
  }

  /** Sends the whole pinned list, as arranged on the page. */
  saveLayout(pinned: PinnedEntry[]): Promise<void> {
    return this.#sendEdit('layout', pinned, '/api/layout', { pinned });
  }

  /** Sends the page's own arrangement; null goes back to the board's order. */
  savePageLayout(pinned: PinnedTile[] | null): Promise<void> {
    return this.#sendEdit('page', pinned, '/api/layout', { page: pinned === null ? null : { pinned } });
  }

  /**
   * Puts someone else's widget on the board: a tile with its reference in the first free place, at
   * its own size, as an edit of the layout. No agent run.
   */
  putOnBoard(ref: string, size: { w: number; h: number }): Promise<void> {
    const board = boardWithEdits(this.#state);
    const pinned = board?.board.pinned ?? [];
    if (hasPinnedWidget(pinned, ref)) return Promise.resolve();
    return this.saveLayout([...pinned, { widget: ref, ...firstFree(pinned, size) }]);
  }

  /**
   * Removes a widget from a board that lives on the hub, its folder with it. Its data stays 7 days,
   * and the board's history can bring it back. Rejects with the hub's error.
   */
  async removeWidget(name: string): Promise<TriggerOutcome> {
    const { outcome } = await this.#call<{ trigger: string; outcome: TriggerOutcome }>('DELETE', `/api/widgets/${encodeURIComponent(name)}`);
    await this.refreshBoard();
    return outcome;
  }

  /**
   * Takes a widget's tile off the board, on its own or out of its folder; the widget itself stays
   * where it is. A folder left without a tile goes.
   */
  takeOffBoard(ref: string): Promise<void> {
    const pinned = boardWithEdits(this.#state)?.board.pinned ?? [];
    return this.saveLayout(withoutTile(pinned, ref));
  }

  /**
   * Has the board scroll to a tile that has just come onto it and mark it, as soon as it stands there
   * (show-new-tiles.ts). The page that asks goes to the board itself. A tile that does not come within
   * SHOW_TILE_MS is let go: the page is not to move long after the press.
   */
  showTile(widget: string): void {
    window.clearTimeout(this.#showTimer);
    this.#set({ tileToShow: widget, newTiles: [...this.#state.newTiles.filter((name) => name !== widget), widget] });
    this.#showTimer = window.setTimeout(() => this.tileShown(widget), SHOW_TILE_MS);
  }

  /** The board has gone to the tile it was to show. */
  tileShown(widget: string): void {
    if (this.#state.tileToShow === widget) this.#set({ tileToShow: null });
  }

  /** The person has seen these tiles on the board: they are no longer marked as new. */
  tilesSeen(widgets: readonly string[]): void {
    this.#set({ newTiles: this.#state.newTiles.filter((name) => !widgets.includes(name)) });
  }

  #showTimer: number | undefined;

  dismissEditNotice(): void {
    this.#set({ editNotice: null });
  }

  #pending(edit: EditKind): PendingEdit<unknown> | null {
    return edit === 'theme' ? this.#state.pendingTheme : edit === 'page' ? this.#state.pendingPage : this.#state.pendingLayout;
  }

  #setPending(edit: EditKind, pending: PendingEdit<unknown> | null, patch: Partial<ClientState> = {}): void {
    if (edit === 'theme') this.#set({ pendingTheme: pending as PendingEdit<ThemeFile> | null, ...patch });
    else if (edit === 'page') this.#set({ pendingPage: pending as PendingEdit<PinnedTile[] | null> | null, ...patch });
    else this.#set({ pendingLayout: pending as PendingEdit<PinnedEntry[]> | null, ...patch });
  }

  async #sendEdit(edit: EditKind, value: ThemeFile | PinnedEntry[] | null, url: string, body: unknown): Promise<void> {
    const pending: PendingEdit<unknown> = { value, trigger: null, written: false };
    this.#setPending(edit, pending, { editNotice: null, ...(edit === 'theme' ? { themePreview: null, tryingLook: null } : {}) });
    try {
      let answer: { trigger: string; outcome?: TriggerOutcome } | null = null;
      while (!answer) {
        try {
          answer = await this.#call<{ trigger: string; outcome?: TriggerOutcome }>('PUT', url, body, false);
        } catch (error) {
          if (!(error instanceof UnreachableError)) throw error;
          // The change stays on the page and goes once the server is back; a newer one replaces it.
          this.#set({ editNotice: { edit, message: () => t('The server is restarting. Your change is not saved yet; it is sent when the server is back.'), tone: 'info' } });
          await whenBack();
          if (this.#pending(edit) !== pending) return;
          if (this.#state.editNotice?.edit === edit) this.#set({ editNotice: null });
        }
      }
      const { trigger, outcome } = answer;
      // A later edit of the same kind replaced this one: its outcome no longer matters.
      if (this.#pending(edit) !== pending) return;
      const sent = { ...pending, trigger };
      this.#setPending(edit, sent);
      const early = outcome ?? outcomeThere(trigger);
      if (early) this.#editAnswered(early);
    } catch (error) {
      if (this.#pending(edit) !== pending) return;
      this.#editFailed(edit, error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? () => t('Your AI is offline.') : () => errorSentence(error));
    }
  }

  /** The runner's answer to a board-edit; false when no edit of this page has that trigger. */
  #editAnswered(outcome: TriggerOutcome): boolean {
    for (const edit of ['layout', 'theme', 'page'] as const) {
      const pending = this.#pending(edit);
      if (!pending || pending.trigger !== outcome.id) continue;
      if (!outcome.ok) {
        this.#editFailed(edit, outcome.message ? { text: outcome.message, said: outcome.messageSaid } : () => t('It could not be written.'));
        return true;
      }
      const written = { ...pending, written: true };
      this.#setPending(edit, written);
      // The runner uploads the draft before it answers: the draft is the confirmation, also when the
      // runner kept or left out a tile. A commit may come later.
      if (outcome.message) this.#set({ editNotice: { edit, message: { text: outcome.message, said: outcome.messageSaid }, tone: 'info' } });
      void this.refreshBoard().then(() => {
        if (this.#pending(edit) === written) this.#setPending(edit, null);
      });
      window.setTimeout(() => {
        if (this.#pending(edit) === written) this.#setPending(edit, null);
      }, EDIT_SETTLE_MS);
      return true;
    }
    return false;
  }

  /** The edit did not happen: the board goes back to what it has, and says so. */
  #editFailed(edit: EditKind, why: Told): void {
    // Read in the page's language when shown, the runner's reason too.
    const message = () => {
      const reason = toldText(why);
      return edit === 'layout'
        ? t('The new arrangement was not saved. {reason}', { reason })
        : edit === 'page'
          ? t("The page's arrangement was not saved. {reason}", { reason })
          : t('The new look was not saved. {reason}', { reason });
    };
    this.#setPending(edit, null, { editNotice: { edit, message } });
  }

  /** An edit the runner wrote is done once the board shows it. */
  #reconcileEdits(): void {
    const board = this.#state.board;
    if (!board) return;
    const { pendingTheme, pendingLayout, pendingPage } = this.#state;
    if (pendingTheme?.written && sameValue(pendingTheme.value, board.theme)) this.#set({ pendingTheme: null });
    if (pendingLayout?.written && sameValue(pendingLayout.value, board.board.pinned)) this.#set({ pendingLayout: null });
    if (pendingPage?.written && sameValue(pendingPage.value, board.board.page?.pinned ?? null)) this.#set({ pendingPage: null });
  }

  // --- the background picture ------------------------------------------------------------

  loadAssets(): Promise<void> {
    return this.#load('assets');
  }

  /** Uploads a picture as it is; the hub decides by its bytes what it is. */
  async uploadBackground(file: Blob): Promise<void> {
    const res = await hubFetch('/api/assets/background', {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream', Accept: 'application/json' },
      body: file,
    });
    if (!res.ok) {
      const error = await errorFrom(res);
      if (error.status === 401) this.#signedOut();
      throw error;
    }
    await this.loadAssets();
  }

  async removeBackground(): Promise<void> {
    await this.#call('DELETE', '/api/assets/background');
    this.#set({ assets: { background: null } });
  }

  // --- taking one's tiles along ----------------------------------------------------------

  /**
   * The account's tiles as one zip file, which the browser saves. The runner reads a board in a
   * workspace, so a sleeping workspace is woken first; `from: 'hub'` takes what the hub holds
   * instead, which the page offers when the workspace cannot be reached. Resolves with where the
   * archive came from and how many files were left out of it; a refusal throws its HubError (409
   * `workspace_unreachable` with its `reason` in `details`).
   */
  async downloadTiles(from?: 'hub'): Promise<{ from: 'workspace' | 'hub'; left: number }> {
    if (from !== 'hub' && this.#state.workspaceMode !== 'hub') await this.untilThere();
    const res = await hubFetch('/api/me/export', {
      method: 'POST',
      headers: { Accept: 'application/zip, application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(from ? { from } : {}),
    });
    if (!res.ok) {
      const error = await errorFrom(res);
      if (error.status === 401) this.#signedOut();
      throw error;
    }
    const file = await res.blob();
    // The hub names it after the handle and the day; the page keeps nothing of it.
    const name = /filename="([\w.-]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'tiles.zip'; // i18n-ignore: a file name
    saveFile(file, name);
    return { from: res.headers.get('x-export-from') === 'hub' ? 'hub' : 'workspace', left: Number(res.headers.get('x-export-left')) || 0 };
  }

  // --- one request, and the workspace it may wait for ------------------------------------

  /**
   * Runs a request; a 401 signs the client out, and the error is thrown again for the caller. A
   * `workspace_offline` of a request that waited for the workspace's wake (it slept when it was sent,
   * or its wake failed meanwhile) is marked as one whose wake failed (notWoken), and one to a workspace
   * that has never connected with why it is not there (offlineSentence).
   */
  async #call<T>(method: string, url: string, body?: unknown, again?: boolean): Promise<T> {
    const sleeping = this.#sleeping();
    try {
      return await send<T>(method, url, body, again);
    } catch (error) {
      if (error instanceof HubError && error.status === 401 && !PASSWORD_STEP_REFUSALS.has(error.code)) this.#signedOut();
      if (error instanceof HubError && error.code === 'workspace_offline' && (sleeping || wakeFailure(this.#state.board?.workspace) !== null)) {
        throw new HubError(error.message, error.code, error.status, error.own, { ...error.details, [NOT_WOKEN]: true }, error.said);
      }
      const notThere = whyNotThere(this.#state);
      if (error instanceof HubError && error.code === 'workspace_offline' && notThere) {
        throw new HubError(error.message, error.code, error.status, error.own, { ...error.details, [NOT_THERE]: notThere }, error.said);
      }
      throw error;
    }
  }

  /**
   * Waits for the workspace where it sleeps or its wake failed; says whether it had to. What is encrypted on this page is
   * encrypted for the runner that is there, so it waits here and not at the hub.
   */
  async untilThere(): Promise<boolean> {
    const woke = this.#sleeping() || wakeFailure(this.#state.board?.workspace) !== null;
    if (woke) await this.#untilAwake();
    return woke;
  }

  /** The workspace sleeps or wakes: what needs its runner waits for the wake. */
  #sleeping(): boolean {
    const workspace = this.#state.board?.workspace;
    return Boolean(workspace?.sleep && !workspace.online && workspace.sleep.state !== 'awake');
  }

  /**
   * Waits until the workspace's runner is connected, while the workspace wakes,
   * for what the page must do with the runner there (a secret's value is encrypted for the key of the
   * runner that is connected). Starts a new wake when the last one failed. Rejects as a request whose
   * wake failed, when this one fails too or does not end within its time.
   */
  #untilAwake(timeoutMs = 65_000): Promise<void> {
    if (this.#state.board?.workspace?.online) return Promise.resolve();
    const failed = wakeFailure(this.#state.board?.workspace) !== null;
    if (failed) void this.wakeWorkspace().catch(() => {});
    return new Promise((resolve, reject) => {
      let retried = !failed;
      const notWokenError = () => new HubError('the workspace could not be woken', 'workspace_offline', 409, false, { [NOT_WOKEN]: true }); // i18n-ignore
      const check = () => {
        const workspace = this.#state.board?.workspace;
        if (workspace?.online) return done(resolve);
        // The new wake has begun once the failure is gone; a failure after that is this wake's.
        if (wakeFailure(workspace) === null) retried = true;
        else if (retried) return done(() => reject(notWokenError()));
      };
      const timer = window.setTimeout(() => done(() => reject(notWokenError())), timeoutMs);
      const unsubscribe = this.subscribe(check);
      const done = (settle: () => void) => {
        window.clearTimeout(timer);
        unsubscribe();
        settle();
      };
      check();
    });
  }

  /** The names of the widgets in the published board: what can be shared. */
  async publishedNames(): Promise<Set<string>> {
    const board = await this.#call<BoardResponse>('GET', '/api/board?view=published');
    return new Set(Object.keys(board.widgets));
  }

  // --- the first visit -------------------------------------------------------------------

  /**
   * The account's first visit and its workspace. The first answer of this load decides whether the
   * page shows /welcome; later ones only follow what changed.
   */
  async loadOnboarding(): Promise<void> {
    let onboarding: OnboardingResponse;
    try {
      onboarding = await this.#askOnboarding(() => this.#call<OnboardingResponse>('GET', '/api/onboarding'));
    } catch {
      if (this.#state.onboarding || this.#state.auth === 'signed-out') return;
      // No answer yet (the hub busy, or not reached): asked again, and the board waits for it.
      window.setTimeout(() => void this.loadOnboarding(), 2000);
      return;
    }
    if (!this.#welcomeDecided) {
      this.#welcomeDecided = true;
      this.#set({ onboarding, welcome: onboarding.state === 'agent' ? { connected: null } : null });
    } else {
      this.#onboardingEvent(onboarding);
    }
  }

  /** How many times the hub's events told of the first visit and the workspace (`onboarding`). */
  #onboardingHeard = 0;

  /**
   * An answer about the first visit. Where an event came while it was on its way, the event knows more
   * of the workspace: a workspace that could not be made does not go back to being made.
   */
  async #askOnboarding(ask: () => Promise<OnboardingResponse>): Promise<OnboardingResponse> {
    const heard = this.#onboardingHeard;
    const answer = await ask();
    const now = this.#state.onboarding;
    return heard === this.#onboardingHeard || !now ? answer : { ...answer, workspace: now.workspace };
  }

  #onboardingEvent(onboarding: OnboardingResponse): void {
    const { welcome } = this.#state;
    this.#set({ onboarding });
    // Finished elsewhere (another tab, another device): this page goes to the board, unless it is in
    // the middle of a sign-in or says that one ended well.
    if (welcome && welcome.connected === null && onboarding.state === 'done' && !runs(signIn.get().login)) this.leaveWelcome();
  }

  /** Keeps the person's choice of the AI, so that a reload or another device comes back to it. */
  async chooseOnboardingAgent(agent: AgentName): Promise<void> {
    const onboarding = await this.#askOnboarding(async () => (await this.#call<{ onboarding: OnboardingResponse }>('PUT', '/api/onboarding', { agent })).onboarding);
    this.#set({ onboarding });
  }

  /** Goes on without an AI: the first visit is over, and the board shows. */
  async skipOnboarding(): Promise<void> {
    try {
      const onboarding = await this.#askOnboarding(async () => (await this.#call<{ onboarding: OnboardingResponse }>('PUT', '/api/onboarding', { skip: true })).onboarding);
      this.#set({ onboarding });
    } catch (error) {
      if (!(error instanceof HubError && error.code === 'onboarding_done')) throw error;
    }
    this.leaveWelcome();
  }

  /** The sign-in of an AI ended well: /welcome says so. */
  aiConnected(agent: AgentName): void {
    if (this.#state.welcome) this.#set({ welcome: { connected: agent } });
  }

  /** From /welcome to the board. */
  leaveWelcome(): void {
    this.#set({ welcome: null });
    if (!runs(signIn.get().login)) closeLogin();
    if (window.location.pathname === '/welcome') {
      window.history.replaceState(null, '', '/');
      window.dispatchEvent(new Event('shell:navigate'));
    }
  }

  /**
   * Whether the chat opens by itself as this load shows the board: settled once per load, while `first`
   * is true. Not while something else on the page comes first (`later`); opened by the person it is on
   * the builder then too, whose greeting waits there. Never for a person who went on without an AI,
   * whom nobody there could answer.
   */
  takeFirstChat(later: boolean): boolean {
    if (this.#firstChatTaken || !this.#state.onboarding?.first || this.#state.onboarding.skipped || this.#state.noBuilder) return false;
    this.#firstChatTaken = true;
    toChat.choose('builder');
    return !later;
  }

  /** What the administrator's entries hold, again, where they were loaded. */
  #reloadAdmin(): void {
    if (this.#state.newAccounts) void this.loadNewAccounts().catch(() => {});
    if (this.#state.adminAccounts) void this.loadAdminAccounts().catch(() => {});
  }

  // --- new accounts, for administrators --------------------------------------------------

  async loadNewAccounts(): Promise<void> {
    const newAccounts = await this.#call<NewAccountsResponse>('GET', '/api/admin/new-accounts');
    this.#set({ newAccounts });
  }

  /** Makes an invitation; its link is in this answer only. */
  async makeInvitation(note: string): Promise<NewInvitationResponse> {
    const made = await this.#call<NewInvitationResponse>('POST', '/api/admin/invitations', { note }, false);
    void this.loadNewAccounts().catch(() => {});
    return made;
  }

  /** Whether persons who join from now on start with the builder. */
  async setNewAccountsBuilder(builder: boolean): Promise<void> {
    this.#set({ newAccounts: await this.#call<NewAccountsResponse>('PUT', '/api/admin/new-accounts', { builder }) });
  }

  async withdrawInvitation(id: string): Promise<void> {
    await this.#call('DELETE', `/api/admin/invitations/${encodeURIComponent(id)}`);
    await this.loadNewAccounts();
  }

  // --- every account on the hub, for administrators --------------------------------------

  /** Every account, newest first, with its address, and the workspaces to remove and the terms. */
  async loadAdminAccounts(): Promise<void> {
    const adminAccounts = await this.#call<AdminAccountsResponse>('GET', '/api/admin/accounts');
    this.#set({ adminAccounts });
  }

  /** "Try again" for a workspace that could not be made: in the account's row, and in the bell. */
  async retryWorkspace(handle: string): Promise<void> {
    await this.#call('POST', `/api/admin/workspaces/${encodeURIComponent(handle)}/retry`, undefined, false);
    if (this.#state.adminAccounts) await this.loadAdminAccounts();
  }

  /** Switches a person's builder on or off; the answer is the list again. */
  async setAccountBuilder(handle: string, on: boolean): Promise<void> {
    this.#set({ adminAccounts: await this.#call<AdminAccountsResponse>('PUT', `/api/admin/accounts/${encodeURIComponent(handle)}/builder`, { on }) });
  }

  /** An administrator removed the workspace of a deleted account on the server. */
  async workspaceRemoved(handle: string): Promise<void> {
    this.#set({ adminAccounts: await this.#call<AdminAccountsResponse>('DELETE', `/api/admin/workspace-removals/${encodeURIComponent(handle)}`) });
  }

  /** What a deletion of the account takes with it, or why the hub refuses it. */
  adminDeletionPreview(handle: string): Promise<AdminDeletionPreview> {
    return this.#call<AdminDeletionPreview>('GET', `/api/admin/accounts/${encodeURIComponent(handle)}/deletion`);
  }

  /** Deletes another account, with the handle typed again, the administrator's password and the page accounts that go with it. */
  async adminDeleteAccount(handle: string, password: string, typed: string, pageAccounts: readonly string[]): Promise<void> {
    // Not #call: a wrong password is a 401 that must not sign the administrator out.
    await send('DELETE', `/api/admin/accounts/${encodeURIComponent(handle)}`, { handle: typed, password, pageAccounts }, false);
  }

  /** The words of something the person said (chat/voice/); empty when there are none in the sound. */
  async spokenWords(sound: Int16Array<ArrayBuffer>): Promise<string> {
    const { text } = await this.#call<{ text: string }>('POST', '/api/speech/words', sound);
    return text;
  }

  // --- the tiles' own lines in Now ---------------------------------------------------------

  // --- what others changed in a tile (crates/sharing) --------------------------------

  // --- the board's order today ------------------------------------------------------------

  /**
   * Today's order of the board goes (`DELETE /api/arranged`): the board shows the person's own order
   * at once, and follows the hub's `board` event.
   */
  async dropArranged(): Promise<void> {
    const board = this.#state.board;
    if (board?.arranged) {
      const { arranged: _, ...rest } = board;
      this.#set({ board: rest });
    }
    try {
      await this.#call('DELETE', '/api/arranged');
    } finally {
      void this.refreshBoard();
    }
  }

  // --- the chat, opened at a place -------------------------------------------------------

  // --- page accounts ---------------------------------------------------------------------

  loadPageAccounts(): Promise<void> {
    return this.#load('pageAccounts');
  }

  async createPageAccount(handle: string, name: string): Promise<PageAccount> {
    const account = await this.#call<PageAccount>('POST', '/api/page-accounts', { handle: handle.trim().toLowerCase(), name });
    await this.loadPageAccounts();
    return account;
  }

  async addPageManager(account: string, handle: string): Promise<void> {
    await this.#call('PUT', `/api/page-accounts/${encodeURIComponent(account)}/managers/${encodeURIComponent(handle.trim().toLowerCase())}`);
    await this.loadPageAccounts();
  }

  /**
   * Removes a manager; resolves with what that also ended: the sources the manager made for the
   * account, and the account's push addresses, which keep working.
   */
  async removePageManager(account: string, handle: string): Promise<ManagerRemoved> {
    const answer = await this.#call<ManagerRemovedResponse>('DELETE', `/api/page-accounts/${encodeURIComponent(account)}/managers/${encodeURIComponent(handle)}`);
    await this.loadPageAccounts();
    return answer.removed ?? { sources: [], pushAddresses: [] };
  }

  /**
   * Switches the session into a page account, or back with null. The whole page loads again: every
   * stream, cache and policy belongs to the account that was open.
   */
  async actAs(handle: string | null): Promise<void> {
    // A tile's change that waits is the present account's.
    await changesSent();
    if (handle === null) await this.#call('DELETE', '/api/session/act-as');
    else await this.#call('POST', '/api/session/act-as', { handle });
    loadPage('/');
  }

  // --- embed hosts -----------------------------------------------------------------------

  /**
   * Allows embeds from `host` for this account. The page then loads again, so that the shell's
   * policy lets the frame in.
   */
  async allowEmbedHost(host: string): Promise<void> {
    const { hosts } = await this.#call<EmbedHostsResponse>('GET', '/api/me/embed-hosts');
    if (!hosts.includes(host)) await this.#call('PUT', '/api/me/embed-hosts', { hosts: [...hosts, host] });
    window.location.reload();
  }

  // --- what another part of the page puts into the chat ------------------------------------

  /**
   * Has the board show the First steps card, at its top or at its offer to connect an AI. The page
   * that asks goes to the board itself.
   */
  showFirstSteps(part: FirstStepsPart = 'card'): void {
    this.#set({ firstStepsAsked: { part, n: (this.#state.firstStepsAsked?.n ?? 0) + 1 } });
  }

  /** The board showed the card it was asked for. */
  takeFirstSteps(n: number): void {
    if (this.#state.firstStepsAsked?.n === n) this.#set({ firstStepsAsked: null });
  }

  /** Something of this page waits unsent: an edit of the look or the layout, a tile's change. */
  readonly waitsUnsent = (): boolean => {
    const s = this.#state;
    return (
      s.themePreview !== null ||
      s.pendingTheme !== null ||
      s.pendingLayout !== null ||
      s.pendingPage !== null ||
      changesWait()
    );
  };

  // --- a tile that knows its people ------------------------------------------------------

  /**
   * The user's answer for a tile, from the step before it or from the settings. The board,
   * what others share and the settings' list follow, and the tile's open frames hear its people anew.
   */
  async answerPeople(key: string, answer: PeopleAnswer): Promise<void> {
    const ref = parseWidgetRef(key);
    const owner = ref ? ref.owner : this.#state.board?.user;
    if (!owner || !this.#server) return;
    await ask('PUT /api/people/{owner}/{tile}/answer', { owner, tile: ref ? ref.name : key, body: { answer } });
    await Promise.all([peopleAgain(key), this.refreshBoard(), kept('GET /api/shared').again(), kept('GET /api/me/people').again()]);
  }

  // --- runtime errors --------------------------------------------------------------------

}
