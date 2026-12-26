// What a person changes of their board on the page. It shows at once, before the board has it: the hub takes the change,
// the workspace makes it, or the hub itself on a board that lives there, and it is over once the board shows it. When it
// was not made, the board goes back to what it has, and a sentence over it says why.

import { errorSentence, notWoken } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { toldText, type Told } from '../i18n/said.ts';
import { holdReload } from '../page-build.ts';
import { UnreachableError, whenBack } from '../reach.ts';
import { HubError } from '../request.ts';
import { isWaking } from '../rules/workspace.ts';
import { outcomeOf, outcomeThere, whenSignedOut, type BoardChanged, type BoardResponse } from '../server/index.ts';
import { dropBoardNotice, sayOverBoard } from './board-notice.ts';
import { store, type Read } from './store.ts';

/** How long the page waits for the board to show a change that was made. */
const SETTLE_MS = 15_000;
/** The hub gives a trigger up by itself, so that an outcome comes however long it takes: the longest that a timer can wait. */
const UNTIL_IT_COMES = 2 ** 31 - 1;

/** The board that is changed, whoever has it. */
export interface BoardBehind {
  /** Asks for the board once more. */
  refresh(): Promise<void>;
}

let behind: BoardBehind = { refresh: () => Promise.resolve() };

/** Who has the board; the page says so before anything is drawn. */
export const editsAreOf = (board: BoardBehind): void => void (behind = board);

/** The board may be another one, by something that is no edit: it is asked for once more. */
export const boardAgain = (): Promise<void> => behind.refresh();

export interface Pending<T> {
  readonly value: T;
  /** The hub has not taken it yet: it is on its way there, or the hub holds it while the workspace wakes. */
  readonly isTaken: boolean;
  /** It is made. It stays until the board shows it. */
  readonly isMade: boolean;
}

/** Whether a change waits for the workspace to wake: the hub holds it until the workspace is there. */
export const waitsForWake = (pending: Pending<unknown> | null, workspace: Parameters<typeof isWaking>[0]): boolean => pending !== null && !pending.isTaken && isWaking(workspace);

/** What it reads is the change that is on its way; null while there is none. */
export interface Edit<T> extends Read<Pending<T> | null> {
  /**
   * Shows the change and sends it; a newer one takes the place of one that is on its way. The answer comes once the hub
   * has taken it, and is false when it is known by then that it was not made.
   */
  readonly send: (value: T) => Promise<boolean>;
  /** The board is another one now: a change that it shows is over. */
  readonly seen: (board: BoardResponse) => void;
}

interface Kind<T> {
  /** Tells one kind of change from the others. */
  name: string;
  put: (value: T) => Promise<BoardChanged>;
  /** What the board has of it. */
  of: (board: BoardResponse) => T;
  /** The sentence when it was not made. */
  notMade: (reason: string) => string;
}

/** JSON with its keys in order, to compare what was sent with what the board has. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  const fields = Object.entries(value).filter(([, field]) => field !== undefined);
  return `{${fields.sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(',')}}`;
}

export function edits<T>({ name, put, of, notMade }: Kind<T>): Edit<T> {
  const pending = store<Pending<T> | null>(null);
  whenSignedOut(() => pending.set(null));
  holdReload(() => pending.get() !== null);

  /** Tries until the server is there, which may restart just now; null when a newer change took its place meanwhile. */
  const taken = async (mine: Pending<T>): Promise<BoardChanged | null> => {
    for (;;) {
      try {
        return await put(mine.value);
      } catch (error) {
        if (!(error instanceof UnreachableError)) throw error;
        const message = () => t('The server is restarting. Your change is not saved yet; it is sent when the server is back.');
        sayOverBoard({ about: name, message, tone: 'info' });
        await whenBack();
        if (pending.get() !== mine) return null;
        dropBoardNotice(name);
      }
    }
  };

  const failed = (why: Told) => {
    pending.set(null);
    // Read in the page's language when it is shown, the workspace's reason too.
    sayOverBoard({ about: name, message: () => notMade(toldText(why)) });
  };

  const made = (mine: Pending<T>, { message, messageSaid }: Outcome) => {
    const over = () => {
      if (pending.get() === shown) pending.set(null);
    };
    const shown = { ...mine, isMade: true };
    pending.set(shown);
    // It may have been made otherwise than it was sent, such as without a tile that is gone.
    if (message) sayOverBoard({ about: name, message: { text: message, said: messageSaid }, tone: 'info' });
    void behind.refresh().then(over);
    window.setTimeout(over, SETTLE_MS);
  };

  const ended = (mine: Pending<T>, outcome: Outcome) => {
    if (pending.get() !== mine) return;
    if (outcome.ok) made(mine, outcome);
    else failed(outcome.message ? { text: outcome.message, said: outcome.messageSaid } : () => t('It could not be written.'));
  };

  const refused = (error: unknown): Told =>
    error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? () => t('Your AI is offline.') : () => errorSentence(error);

  return {
    get: pending.get,
    subscribe: pending.subscribe,
    use: pending.use,
    send: async (value) => {
      const sent: Pending<T> = { value, isTaken: false, isMade: false };
      pending.set(sent);
      dropBoardNotice();
      try {
        const answer = await taken(sent);
        // A later change took its place: how this one ends no longer matters.
        if (!answer || pending.get() !== sent) return true;
        const waits = { ...sent, isTaken: true };
        pending.set(waits);
        const outcome = answer.outcome ?? outcomeThere(answer.trigger);
        if (outcome) ended(waits, outcome);
        else void outcomeOf(answer.trigger, UNTIL_IT_COMES).then((late) => late && ended(waits, late));
        return outcome?.ok ?? true;
      } catch (error) {
        if (pending.get() !== sent) return true;
        failed(refused(error));
        return false;
      }
    },
    seen: (board) => {
      const now = pending.get();
      if (now?.isMade && canonical(now.value) === canonical(of(board))) pending.set(null);
    },
  };
}

type Outcome = Pick<NonNullable<BoardChanged['outcome']>, 'ok' | 'message' | 'messageSaid'>;
