// What a tile gets only right after the person's own press in its very frame: a mark of theirs, the page's window that asks
// the others, and the page's graph. A tile, also one made by a stranger, gets none of them by itself.
//
// What the shell tells a widget's code is for its developer, the agent, and stays English; what the person sees on the tile
// is the page's own sentence.

import { cameInByItself } from '../parts/focus-guard.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../server/index.ts';
import type { FrameTalk, Said } from './frame-talk.ts';
import { pressedOn } from './frames.ts';

/** Per frame: at most one mark change a second and three in five seconds. */
const MARK_FRAME_GAP_MS = 1000;
const MARK_FRAME_BURST = 3;
const MARK_FRAME_WINDOW_MS = 5000;

/**
 * What a tile is told when it asks for a mark without the person's own
 * press on its own frame; for its developer, the agent, in English.
 */
// i18n-ignore
const NO_PRESS = 'The board did not set this mark: a mark is set only right after the person looking pressed, tapped or typed in this tile. Set it in answer to what they do, in a click, change or submit handler.';
// i18n-ignore
const NO_PEOPLE = 'This tile does not know its people here, so it has no marks.';
/** A frame that asks for more than one mark change a second, or three in five seconds. */
// i18n-ignore
const TOO_FAST = 'The board did not set this mark: a tile changes marks at most once a second and three times in five seconds. One press is one change.';

/** What a tile is told when it wants to ask its people without the person's own press on its own frame. */
// i18n-ignore
const NO_PRESS_ASK = 'The board did not open the question: board.ask works only right after the person looking pressed, tapped or typed in this tile. Call it in a click or submit handler.';
// i18n-ignore
const NO_ASK = 'Nobody can be asked from here: only the tile\'s owner and the people who may change it ask, on their own board. board.canAsk says whether.';
// i18n-ignore
const BAD_ASK = 'board.ask takes { text, answers, need, until, change }: a text, 2 to 5 answers of which the first is the yes, need as a number or "all", until as an ISO time, and one small change of the tile\'s data.';

/** What a tile is told when it wants the page's graph without the person's own press on its own frame. */
// i18n-ignore
const NO_PRESS_GRAPH = 'The board did not open the graph: board.openGraph works only right after the person looking pressed, tapped or typed in this tile. Call it in a click handler.';
// i18n-ignore
const NO_GRAPH = 'The board shows no graph here: board.canOpenGraph says whether it does.';

/** Lets a frame through at most once a second and three times in five seconds. */
function notTooOften(): () => boolean {
  let times: number[] = [];
  return () => {
    const at = Date.now();
    const recent = times.filter((time) => at - time < MARK_FRAME_WINDOW_MS);
    const tooFast = (recent.length > 0 && at - recent[recent.length - 1]! < MARK_FRAME_GAP_MS) || recent.length >= MARK_FRAME_BURST;
    times = tooFast ? recent : [...recent, at];
    return !tooFast;
  };
}

/** The mark changes that one frame asks for, for as long as its document lives. */
export function frameMarks(): (talk: FrameTalk, message: Said<'board:mark'>) => void {
  const mayNow = notTooOften();
  return ({ terms, source, dataKey, element, now, post }, message) => {
    const refuse = (code: string, error: string) => post({ type: 'board:mark-result', id: message.id, ok: false, error, code });
    if (!terms.knowsPeople || !source.mark) {
      refuse('no_people', NO_PEOPLE);
      return;
    }
    // Only while this very frame has the keyboard, shortly after a press or key of
    // the person's (the browser's notion, as a link opens, frames.ts); and, when it got the keyboard
    // other than by a press or key inside it, not until the person's last action elsewhere has run
    // out (5 seconds: a press elsewhere, the page's Tab, a resting pointer), or 1 second after a
    // press on its own "Press to use" (focus-guard.ts).
    const frame = element();
    if (!pressedOn(frame) || (frame && cameInByItself(frame))) {
      refuse('no_press', NO_PRESS);
      now().onRuntimeError(
        t('A mark was not set. The board sets a mark only right after the person looking pressed, tapped or typed in this tile. Set it in answer to what they do, in a click, change or submit handler.'),
        '',
      );
      return;
    }
    if (!mayNow()) {
      refuse('too_fast', TOO_FAST);
      return;
    }
    const change = message.clear ? { key: message.key, ...(message.keys ? { keys: message.keys } : {}), clear: message.clear } : { key: message.key, value: message.value };
    source.mark(dataKey, change).then(
      (answer) => post({ type: 'board:mark-result', id: message.id, ok: true, marks: answer.marks, ...(answer.keys ? { keys: answer.keys } : {}) }),
      (error: unknown) => refuse(error instanceof HubError ? error.code : 'unreachable', error instanceof Error ? error.message : String(error)),
    );
  };
}

/**
 * Before a window of the page opens at a press in the frame, the keyboard leaves it for the tile's menu button, which gets it
 * back when the window closes: given back to the frame it would look as if the tile had taken it by itself.
 */
export function leaves(frame: HTMLIFrameElement): void {
  const back = frame.closest('article')?.querySelector<HTMLElement>('.tile-menu-button');
  if (back) back.focus({ preventScroll: true });
  else frame.blur();
}

/** The tile wants to ask its people something: the page opens its own window, filled in. What then asks is the window's own button. */
export function askOthers({ element, now, post }: FrameTalk, message: Said<'board:ask'>): void {
  const refuse = (code: string, error: string) => post({ type: 'board:ask-result', id: message.id, ok: false, error, code });
  const { onAsk: open, asks } = now();
  if (!open || !asks?.can) {
    refuse('not_here', NO_ASK);
    return;
  }
  // The person's own press in this very frame, judged as for a mark: a tile cannot bring the window up by itself.
  const frame = element();
  if (!frame || !pressedOn(frame)) {
    refuse('no_press', NO_PRESS_ASK);
    now().onRuntimeError(
      t('A question was not opened. The board opens one only right after the person looking pressed, tapped or typed in this tile. Ask in answer to what they do, in a click or submit handler.'),
      '',
    );
    return;
  }
  if (message.request === null) {
    refuse('invalid_ask', BAD_ASK);
    return;
  }
  // In the seconds after the person opened the tile, a press in it looks like the one that opened it.
  const offered = cameInByItself(frame);
  if (!offered) leaves(frame);
  open(message.request, offered);
  post({ type: 'board:ask-result', id: message.id, ok: true });
}

/** The tile wants its notes shown in the page's graph, in its place. */
export function openGraph({ terms, element, now, post }: FrameTalk, message: Said<'board:graph'>): void {
  const open = terms.hasGraph ? now().onGraph : undefined;
  const code = !open ? 'not_here' : pressedOn(element()) ? null : 'no_press';
  if (code !== null) {
    post({ type: 'board:graph-result', id: message.id, ok: false, error: code === 'no_press' ? NO_PRESS_GRAPH : NO_GRAPH, code });
    return;
  }
  post({ type: 'board:graph-result', id: message.id, ok: true });
  open?.(message.note);
}
