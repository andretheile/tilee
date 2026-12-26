// What follows on a page of the board from somebody being signed in: the board loads, the live news stream in for as long as
// they are, and the account and the first visit are asked for. The board itself has it (BoardApp.tsx), and a page of
// somebody else's whose visitor has a board here (VisitorBoard.tsx).

import { beginVisit, countVisits, leaveBoard, loadBoard, whenBoardCame } from '../board/index.ts';
import { askedFirst, forgetFirst } from '../board-shown.ts';
import type { Connection } from '../components/Connection.tsx';
import { account, firstVisit, followAccount, followFirstVisit } from '../entry/index.ts';
import { heardPageBuild } from '../page-build.ts';
import { store } from '../parts/store.ts';
import { sentBefore } from '../reach.ts';
import { HubError, send } from '../request.ts';
import { closeStream, hear, openStream, sendsBy, signedOut, streamOpen, whenSignedIn, whenSignedOut, type StreamHolder } from '../server/index.ts';
import { visitBegins } from '../tile/index.ts';
import { wall } from '../wall.ts';
import { sayingWhy } from '../workspace/index.ts';

/** Whether somebody is: `unknown` until the first answer, and always `signed-in` on a board without accounts. */
export const auth = store<'unknown' | 'signed-in' | 'signed-out'>('unknown');
/** How the live stream stands. */
export const connection = store<Connection>('connecting');

/** The answers of a step that asks for the password again: a 401 that says nothing of the session. */
const PASSWORD_STEP_REFUSALS = new Set(['bad_credentials', 'confirmation_required', 'bad_passkey']);

// Any other 401 means that the hub knows this browser no more.
sendsBy(async <T>(method: string, url: string, body?: unknown, again?: boolean) => {
  try {
    return await sayingWhy(() => send<T>(method, url, body, again));
  } catch (error) {
    if (error instanceof HubError && error.status === 401 && !PASSWORD_STEP_REFUSALS.has(error.code)) signedOut();
    throw error;
  }
});

sentBefore(askedFirst);

let isRunning = false;
let endVisits = () => {};

const stream: StreamHolder = {
  up: () => connection.set('live'),
  down: connection.set,
  // Asking for the board tells whether the hub is down or the session ended (signed out elsewhere, or a new password): a 401
  // shows the sign-in page, and only a page that is still signed in opens the stream anew.
  stillWanted: async () => {
    await loadBoard();
    return isRunning && auth.get() === 'signed-in';
  },
};

function connect(): void {
  if (isRunning && auth.get() !== 'signed-out') openStream(stream);
}

/** Loads the board and follows it, until what this answers is called. */
export function followSession(): () => void {
  if (!isRunning) {
    isRunning = true;
    // The stream opens once the board is here: before that the person may not be signed in.
    void loadBoard();
    endVisits = countVisits();
  }
  return () => {
    isRunning = false;
    leaveBoard();
    endVisits();
    closeStream();
  };
}

/**
 * A wall found that the hub answers while the stream is gone, or may be dead without the browser knowing (Wall.tsx): it opens
 * anew, or the board that never came is asked for again.
 */
export function reconnect(): void {
  if (!isRunning) return;
  if (auth.get() === 'unknown') return void loadBoard();
  connection.set('reconnecting');
  connect();
}

// A board is here, the first or another one: what else a page of the board needs follows.
whenBoardCame(({ board, visit }) => {
  const isFirst = auth.get() !== 'signed-in';
  auth.set('signed-in');
  if (visit) visitBegins(board);
  if (isFirst || !streamOpen()) connect();
  if (board.mode !== 'server') return;
  void account.need();
  void (isFirst ? firstVisit.load() : firstVisit.need());
});

whenSignedOut(() => {
  forgetFirst();
  auth.set('signed-out');
  connection.set('connecting');
});
whenSignedIn(() => {
  auth.set('unknown');
  if (!wall) beginVisit();
  return loadBoard();
});

// Which build of the page the hub serves (page-build.ts).
hear<{ id: string }>('build', ({ id }) => heardPageBuild(id));
followAccount();
followFirstVisit();
