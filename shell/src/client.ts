// What is not in an area of its own yet: whether somebody is signed in and what their pages follow of it, when the event
// stream is open, and what a request means that the workspace could not take.

import { beginVisit, board, boardTold, boardView, countVisits, leaveBoard, loadBoard, whenBoardCame, type Came } from './board/index.ts';
import { errorSentence, notThereSentence, notWoken, notWokenSentence, NOT_THERE, NOT_WOKEN, offlineSentence } from './error-sentence.ts';
import { heardPageBuild } from './page-build.ts';
import { toChat } from './parts/to-chat.ts';
import { hubFetch, UnreachableError } from './reach.ts';
import { errorFrom, HubError, send } from './request.ts';
import { canReach, isWaking, wakeFailure } from './rules/workspace.ts';
import {
  ask,
  closeStream,
  hear,
  kept,
  knownSigninOptions,
  openStream,
  sendsBy,
  signedOut,
  streamOpen,
  subscribeSigninOptions,
  whenSignedIn,
  whenSignedOut,
  type FirstVisit,
  type ProposedContents,
  type SigninOptions,
  type StreamHolder,
  type WorkspaceMode,
} from './server/index.ts';
import { conversationMode, parseWidgetRef, type AccountSettingsResponse, type AccountUser, type BoardResponse, type BoardView, type PeopleAnswer, type WakeResponse, type WorkspaceStatus } from './shared/index.ts';
import { askedAgain, closeProposed, peopleAgain, visitBegins } from './tile/index.ts';
import type { Connection } from './components/Connection.tsx';
import { wall } from './wall.ts';

// What an error of the client's calls is and says: whoever calls the client gets it here too.
export { errorSentence, HubError, notWoken, notWokenSentence, offlineSentence, UnreachableError };
export { canReach, isWaking, wakeFailure };

/** `unknown` until the first answer; a local hub is always `signed-in`. */
type Auth = 'unknown' | 'signed-in' | 'signed-out';

export interface ClientState {
  board: BoardResponse | null;
  connection: Connection;
  auth: Auth;
  /** The view asked for: the owner's own draft, or the published board. */
  view: BoardView;
  me: AccountUser | null;
  /** Server mode: while the session acts for a page account, the person signed in. */
  actor: AccountUser | null;
  /**
   * Server mode: the account's first visit and where its workspace is, loaded
   * with the board. The page shows nothing of the board before it is known.
   */
  onboarding: FirstVisit | null;
  /** Server mode: the person who signed in is an administrator. */
  admin: boolean;
  /** Server mode: this server's name in full addresses (`tilee.example`); null until `/api/me` has said it. */
  server: string | null;
  /** Server mode: how this account's workspace runs (`hub`, `provisioned`, or `byo`). */
  workspaceMode: WorkspaceMode | null;
  /** Server mode: whether mail is set up and what the sign-in page offers, once loaded. */
  mailOptions: SigninOptions | null;
  /**
   * Server mode: an administrator switched the builder off for the person who signed in (`noBuilder`
   * of /api/me): no Builder tab, and nothing that only leads to the builder. Follows the `builder` event.
   */
  noBuilder: boolean;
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
const PASSWORD_STEP_REFUSALS = new Set(['bad_credentials', 'confirmation_required', 'bad_passkey']);

const ACCOUNT = kept('GET /api/me');
const FIRST_VISIT = kept('GET /api/onboarding');

/** The client's state before anything is known: at the page's start, and after signing out. */
function firstState(): ClientState {
  return {
    board: null,
    connection: 'connecting',
    auth: 'unknown',
    view: 'draft',
    me: null,
    actor: null,
    onboarding: null,
    admin: false,
    server: null,
    workspaceMode: null,
    mailOptions: null,
    noBuilder: false,
  };
}

export class BoardClient {
  #state: ClientState = firstState();
  readonly #listeners = new Set<() => void>();
  /** This load has opened the chat by itself once, for the first visit. */
  #firstChatTaken = false;
  /** Ends the count of the board's visits (board/visits.ts). */
  #endVisits = () => {};
  #running = false;

  constructor() {
    sendsBy((method, url, body, again) => this.#call(method, url, body, again));
    whenSignedOut(() => this.#forget());
    whenSignedIn(() => this.#begin());
    this.#followAccount();
    this.#hears();
    // The board keeps itself (board/loaded.ts). What is not in an area of its own yet reads it from the state.
    for (const kept of [board, boardView]) kept.subscribe(() => this.#set({ board: board.get() as BoardResponse | null, view: boardView.get() }));
    whenBoardCame((came) => this.#boardCame(came));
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
    void loadBoard();
    this.#endVisits = countVisits();
  }

  stop(): void {
    this.#running = false;
    leaveBoard();
    this.#endVisits();
    closeStream();
  }

  /**
   * A wall found that the hub answers while its stream is gone, or may be dead without the browser
   * knowing (page/Wall.tsx): the stream opens anew, or the board that never came is asked for again.
   */
  readonly reconnect = (): void => {
    if (!this.#running) return;
    if (this.#state.auth === 'unknown') return void loadBoard();
    this.#set({ connection: 'reconnecting' });
    this.#connect();
  };

  #connect(): void {
    if (this.#running && this.#state.auth !== 'signed-out') openStream(this.#stream);
  }

  readonly #stream: StreamHolder = {
    up: () => this.#set({ connection: 'live' }),
    down: (connection) => this.#set({ connection }),
    // Asking for the board tells whether the hub is down or the session ended (signed out elsewhere, or a new
    // password): a 401 shows the sign-in page, and only a client that is still signed in reconnects.
    stillWanted: async () => {
      await loadBoard();
      return this.#running && this.#state.auth === 'signed-in';
    },
  };

  /** What the hub says as it happens. */
  #hears(): void {
    // Which build of the page the hub serves (page-build.ts).
    hear<{ id: string }>('build', ({ id }) => heardPageBuild(id));
    hear<WorkspaceStatus>('workspace', (workspace) => this.#setWorkspace(workspace));
  }

  // --- account ---------------------------------------------------------------------------

  /** What the areas that are not on their own yet read here: who is signed in, and how far the first visit and the workspace are. */
  #followAccount(): void {
    let known = false;
    const mirror = () => {
      const me = ACCOUNT.get().value;
      const arrived = me !== null && !known;
      known = me !== null;
      // Signed out, the whole state begins anew.
      if (!me) return;
      this.#set({ me: me.user, actor: me.actor ?? null, admin: me.admin === true, server: me.server ?? null, workspaceMode: me.workspaceMode ?? null, noBuilder: me.noBuilder === true, mailOptions: knownSigninOptions() });
      if (arrived && me.otherServers) void kept('GET /api/other-servers').load();
    };
    ACCOUNT.subscribe(mirror);
    subscribeSigninOptions(mirror);
    FIRST_VISIT.subscribe(() => this.#set({ onboarding: FIRST_VISIT.get().value }));
  }

  /** Somebody signed in: their board loads. */
  #begin(): Promise<void> {
    this.#set({ auth: 'unknown' });
    if (!wall) beginVisit();
    return loadBoard();
  }

  /** The session ended or never existed, or another one begins: forget everything that belongs to the user. */
  #forget(): void {
    this.#set({ ...firstState(), auth: 'signed-out' });
    this.#firstChatTaken = false;
  }

  // --- board -----------------------------------------------------------------------------

  /** A board is here, the first or another one: what else a page of the board needs follows. */
  #boardCame({ board, visit }: Came): void {
    const firstLoad = this.#state.auth !== 'signed-in';
    this.#set({ auth: 'signed-in' });
    if (visit) visitBegins(board as BoardResponse);
    if (firstLoad || !streamOpen()) this.#connect();
    if (board.mode !== 'server') return;
    if (!this.#state.me) void ACCOUNT.load();
    if (firstLoad || !this.#state.onboarding) void FIRST_VISIT.load();
  }

  /** The workspace as the hub says it is now, wherever the page keeps it. */
  #setWorkspace(workspace: WorkspaceStatus): void {
    boardTold((board) => ({ ...board, workspace }));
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
      if (error.status === 401) signedOut();
      throw error;
    }
    const file = await res.blob();
    // The hub names it after the handle and the day; the page keeps nothing of it.
    const name = /filename="([\w.-]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'tiles.zip'; // i18n-ignore: a file name
    saveFile(file, name);
    return { from: res.headers.get('x-export-from') === 'hub' ? 'hub' : 'workspace', left: Number(res.headers.get('x-export-left')) || 0 };
  }

  // --- requests ------------------------------------------------------------------------------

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
      if (error instanceof HubError && error.status === 401 && !PASSWORD_STEP_REFUSALS.has(error.code)) signedOut();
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

  /** The words of something the person said (chat/voice/); empty when there are none in the sound. */
  async spokenWords(sound: Int16Array<ArrayBuffer>): Promise<string> {
    const { text } = await this.#call<{ text: string }>('POST', '/api/speech/words', sound);
    return text;
  }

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
    await Promise.all([peopleAgain(key), loadBoard(), kept('GET /api/shared').again(), kept('GET /api/me/people').again()]);
  }
}
