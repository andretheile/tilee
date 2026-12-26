// What a frame writes into its tile's data (`board.setData`, `board.update`), and whether it may.
//
// Someone else's widget writes only while the person has just acted in this very frame (frames.ts), so that it cannot write
// by itself, or at their next press anywhere on the board, to learn from `by` who is looking and when. A board.update trying
// again on the version it was refused with is still that action, a few times. The owner's own widgets need none.

import { t } from '../i18n/index.ts';
import { ChangedError } from './data-source.ts';
import { actedIn } from './frames.ts';
import { stateOf, type FrameTalk, type Said } from './frame-talk.ts';

// What the shell tells a widget's code is for its developer, the agent, and stays English; what the
// person sees on the tile is the page's own sentence.
// i18n-ignore
const READ_ONLY = 'This widget is read-only here.';

/**
 * What someone else's widget is told when it writes while the person looking at it, who may edit
 * it, has not just acted in it; the person's tile shows it
 * among the widget's errors.
 */
const NO_GESTURE =
  // i18n-ignore
  'The board did not save this change: a widget saves only right after the person looking at it clicked, tapped or typed in it. Save in answer to what they do, in a click, change, input or submit handler.';

/**
 * A board.update that met newer data tries again on it, after the answer came back: that is still
 * the change the person made, so it needs no new gesture for this long.
 */
const RETRY_GRACE_MS = 10_000;
/**
 * How often in a row it may: board.update gives up after five tries (UPDATE_TRIES, widget-sdk.js),
 * the first of them the person's own. Their next action in the tile starts anew.
 */
const RETRY_MOST = 4;

export interface FrameWrites {
  take: (talk: FrameTalk, message: Said<'board:set-data'>) => void;
  /** Whether one of its writes has no answer yet. */
  waits: () => boolean;
}

/** The writes of one frame, for as long as its document lives. */
export function frameWrites(): FrameWrites {
  /** The version a refused board.update may try again on without a new gesture, and since when. */
  let retryOn: { base: string | null; at: number } | null = null;
  /** How many writes in a row were let through as such a new try. */
  let retries = 0;
  /** The frame's last write, for the next one that was made of it (`after`). */
  let last: { id: number | string; done: Promise<string> } | null = null;
  /** How many of its writes have no answer yet. */
  let unanswered = 0;

  /** Whether the person's own action lets this write through, now or as a new try of what it began. */
  const mayWrite = ({ terms, element }: FrameTalk, message: Said<'board:set-data'>): boolean => {
    const acted = !terms.needsGesture || actedIn(element());
    const retry = retryOn;
    const again = !acted && 'base' in message && retry !== null && retry.base === (message.base ?? null) && Date.now() - retry.at < RETRY_GRACE_MS;
    retryOn = null;
    if (!acted && !again) return false;
    retries = again ? retries + 1 : 0;
    return true;
  };

  const failed = (talk: FrameTalk, id: number | string, error: unknown) => {
    // Nobody is there any more to try again, or to say it.
    if (!talk.there()) talk.source.changeLost?.(talk.dataKey, error);
    // Someone else changed it meanwhile: board.update tries again on what is stored now.
    if (error instanceof ChangedError && retries < RETRY_MOST) retryOn = { base: error.current.updatedAt, at: Date.now() };
    talk.post({
      type: 'board:set-data-result',
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof ChangedError ? { code: 'changed' as const, ...stateOf(error.current, talk.who()) } : {}),
    });
  };

  return {
    waits: () => unanswered > 0,
    take: (talk, message) => {
      const { id } = message;
      const store = talk.terms.readOnly ? null : talk.now().write;
      if (!store) {
        talk.post({ type: 'board:set-data-result', id, ok: false, error: READ_ONLY });
        return;
      }
      if (!mayWrite(talk, message)) {
        talk.post({ type: 'board:set-data-result', id, ok: false, error: NO_GESTURE, code: 'no_gesture' });
        // Also among the widget's runtime errors, where its author (the agent) finds it, even
        // when the widget swallows the refusal.
        talk.now().onRuntimeError(
          t(
            'A change was not saved. The board did not save this change: a tile saves only right after the person looking at it clicked, tapped or typed in it. Save in answer to what they do, in a click, change, input or submit handler.',
          ),
          '',
        );
        return;
      }
      // A press lets through the writes made with it and no other: each is taken here at once, with
      // its data, also when it then waits for the hub.
      const written = store(message.data, 'base' in message ? (message.base ?? null) : undefined, {
        ...(last && message.after === last.id ? { after: last.done } : {}),
        waits: (waiting) => talk.post({ type: 'board:set-data-waits', id, waiting }),
      });
      last = { id, done: written };
      unanswered += 1;
      const settled = () => {
        unanswered -= 1;
      };
      written.then(settled, settled);
      written.then(
        (updatedAt) => talk.post({ type: 'board:set-data-result', id, ok: true, updatedAt }),
        (error: unknown) => failed(talk, id, error),
      );
    },
  };
}
