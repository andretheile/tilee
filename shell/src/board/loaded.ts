// The board as the hub has it. It is asked for again as long as live news says that it is another one; whoever draws from
// it reads it here.

import { useEffect } from 'react';
import { editsAreOf } from '../parts/edits.ts';
import { store } from '../parts/store.ts';
import { ask, hear, whenFirstUp, whenSignedOut, type BoardResponse, type BoardView, type RefreshStatus } from '../server/index.ts';
import { workspace, workspaceIs } from '../workspace/index.ts';
import { boardCame } from './came.ts';

/**
 * The board is asked for once more after news that an answer may not have; one such follow-up starts at most this often. So
 * a burst of news costs two requests, and a steady stream of it (an agent that writes a tile's file again and again) not a
 * steady stream of requests.
 */
const AGAIN_MS = 1000;
/** On a server the addresses of the tiles' pages are good for 12 hours: fresh ones come well before. */
const ADDRESSES_MS = 60 * 60 * 1000;

/** The board, null until there is one; so a person is signed in as long as it is not null. */
export const board = store<BoardResponse | null>(null);
/** Why the last request brought none, for errorSentence; null when it did. */
export const boardFailure = store<unknown>(null);
/** Which of the two a person looks at: their own, or the published one as others see it. */
export const boardView = store<BoardView>('draft');

/** An answer that has just come. */
export interface Came {
  board: BoardResponse;
  /** The one that was here; null for the first since the person signed in. */
  before: BoardResponse | null;
  /** It begins a visit, and says what others changed since the last one. */
  visit: boolean;
}

const hearers = new Set<(came: Came) => void>();

/** `then` runs with every answer from now on, once the page has it, until what this answers is called. A part of the page that is loaded after the board misses the first ones. */
export function whenBoardCame(then: (came: Came) => void): () => void {
  hearers.add(then);
  return () => void hearers.delete(then);
}

/** While `wanted`, `then` runs at once and with every answer after that, also one that says what is known: for what is asked for again with the next board where the hub did not give it. */
export function useWithEachBoard(then: () => void, wanted: boolean): void {
  useEffect(() => {
    if (!wanted) return;
    then();
    return whenBoardCame(then);
  }, [then, wanted]);
}

let requests = 0;
/** The newest request has no outcome yet; when it began. */
let asking = false;
let askedAt = 0;
/** How often the hub said so far that the board is another one, and how many of these the last answer is known to have. */
let heard = 0;
let has = 0;
/** How many requests failed since the last answer. */
let failures = 0;
let again: number | undefined;
/** When the last follow-up began. */
let againAt = 0;
let addresses: number | undefined;
/** What live news changed since the last request began: its answer may be older. */
let sinceAsked: ((board: BoardResponse) => BoardResponse)[] = [];
let visitDue = false;

/** The next answer for the person's own board begins a visit. */
export const beginVisit = (): void => void (visitDue = true);

/**
 * An answer that says what the one before did is that one, so that nothing on the page is drawn again for it: the page asks
 * once more than it has to (after a gap, or as the stream begins), and mostly nothing happened. Whoever needs every answer
 * hears it by `whenBoardCame`. When a workspace that can be
 * reached was last heard is another time in each answer, and shows nowhere until it is offline, which the hub says.
 */
function theSame(before: BoardResponse | null, now: BoardResponse): BoardResponse {
  const said = (board: BoardResponse) => JSON.stringify(board.workspace?.online ? { ...board, workspace: { ...board.workspace, lastSeen: null } } : board);
  return before && said(before) === said(now) ? before : now;
}

/** Asks for the board now, as something changed that the hub's news does not say, or not soon enough. It never rejects: a failure is in `boardFailure`. */
export async function loadBoard(): Promise<void> {
  const request = ++requests;
  asking = true;
  askedAt = Date.now();
  sinceAsked = [];
  const view = boardView.get();
  // This answer is the newest word on everything that was heard before the request began.
  const known = heard;
  const visit = visitDue && view === 'draft';
  window.clearTimeout(again);
  try {
    // While the server restarts this waits quietly; the banner says so (reach.ts).
    const answer = await ask('GET /api/board', { query: { ...(view === 'published' ? { view } : visit && { visit: '1' }) } });
    if (request !== requests) return;
    const before = board.get();
    const now = theSame(before, sinceAsked.reduce<BoardResponse>((changed, change) => change(changed), answer));
    board.set(now);
    boardCame(before, now);
    workspaceIs(now.workspace ?? null);
    boardFailure.set(null);
    if (visit) visitDue = false;
    has = known;
    failures = 0;
    for (const hearer of hearers) hearer({ board: now, before, visit });
    // What was heard while this answer was on its way may be missing from it.
    if (has !== heard) askAgain();
    window.clearTimeout(addresses);
    if (now.mode === 'server') addresses = window.setTimeout(() => void loadBoard(), ADDRESSES_MS);
  } catch (error) {
    if (request !== requests) return;
    boardFailure.set(error);
    failures++;
    // What was heard is still to come, and no later news may say so again.
    if (has !== heard) askAgain();
  } finally {
    if (request === requests) asking = false;
  }
}

/** A follow-up: at once, unless the last one began less than AGAIN_MS ago. After a failure the pause is twice as long, and twice that after the next, up to about a minute. */
function askAgain(): void {
  window.clearTimeout(again);
  again = window.setTimeout(
    () => {
      againAt = Date.now();
      void loadBoard();
    },
    Math.max(0, againAt + AGAIN_MS * 2 ** Math.min(failures, 6) - Date.now()),
  );
}

/**
 * The hub said that the board is another one: it is asked for until an answer has what was told. At once for a single piece
 * of news; one that comes while a request is on its way, or less than AGAIN_MS after one began, has a follow-up, and one
 * follow-up is for all that came until then.
 */
function moved(): void {
  heard++;
  // The request on its way asks once more when it has its outcome.
  if (asking) return;
  if (Date.now() - askedAt < AGAIN_MS) askAgain();
  else void loadBoard();
}

/** Shows the board so from here on, until the hub's next answer. */
export function showBoard(to: (board: BoardResponse) => BoardResponse): void {
  const now = board.get();
  if (now) board.set(to(now));
}

/**
 * The hub said how one part of the board is now, and the page shows it so. An answer that is on its way may be older: with
 * `stays` it gets the same change, else the board is asked for once more after it.
 */
export function boardTold(to: (board: BoardResponse) => BoardResponse, stays = false): void {
  if (stays) sinceAsked.push(to);
  else heard++;
  showBoard(to);
}

/** Shows the person's own board, or the published one. */
export function showView(view: BoardView): void {
  if (view === boardView.get()) return;
  boardView.set(view);
  void loadBoard();
}

/** `tile` has another version now, which its frame loads. */
const withRevision = (tile: string, revision: string) => (now: BoardResponse) => {
  const widget = now.widgets[tile];
  return widget ? { ...now, widgets: { ...now.widgets, [tile]: { ...widget, revision } } } : now;
};

// `now` is Today, `playbooks` are the tiles' instructions, which the board says of each; `shared`: somebody shared a tile, or no longer does.
for (const news of ['board', 'shared', 'playbooks', 'now']) hear(news, moved);
// A mark of one entry in a tile is no matter of the board's.
hear<{ key?: string; marks?: unknown }>('people', ({ key, marks }) => {
  if (key === undefined || !marks) moved();
});
hear('connectors', () => {
  if (Object.values(board.get()?.widgets ?? {}).some(({ runsAt }) => runsAt)) moved();
});
hear<{ name: string; revision: string; view?: BoardView }>('widget', ({ name, revision, view }) => {
  const now = board.get();
  if (view !== undefined && view !== now?.view) return;
  if (now?.widgets[name] && now.widgets[name].revision !== revision) boardTold(withRevision(name, revision));
});
hear<{ ref: string; revision: string }>('shared-widget', ({ ref, revision }) => {
  if (board.get()?.widgets[ref]) boardTold(withRevision(ref, revision));
});
// What the hub said between the page's first request and the stream went past it.
whenFirstUp(() => void loadBoard());
editsAreOf({ refresh: loadBoard });
hear<{ widgets: Record<string, RefreshStatus> }>('refresh', ({ widgets }) =>
  boardTold((now) => {
    const known = Object.entries(widgets).filter(([tile]) => now.widgets[tile]?.refresh);
    return { ...now, widgets: { ...now.widgets, ...Object.fromEntries(known.map(([tile, refresh]) => [tile, { ...now.widgets[tile]!, refresh }])) } };
  }, true),
);

// How the workspace stands is news of its own (workspace/state.ts), and the board says it too.
workspace.subscribe(() => {
  const now = workspace.get();
  if (now && board.get()?.workspace !== now) boardTold((board) => ({ ...board, workspace: now }));
});

/** The page needs the board no more: nothing of it is asked for by itself. */
export function leaveBoard(): void {
  window.clearTimeout(again);
  window.clearTimeout(addresses);
}

whenSignedOut(() => {
  leaveBoard();
  // One that is still on its way is for whoever was signed in.
  requests++;
  asking = false;
  has = heard;
  failures = 0;
  board.set(null);
  boardFailure.set(null);
  boardView.set('draft');
});
