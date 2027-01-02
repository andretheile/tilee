// What the buttons of a tile of the person's own do outside of it: the actions of its `widget.json`, which its script does
// at a service on the internet (`board.run`), and its own refresh and jobs (`board.start`).
//
// An action that changes something goes on only after a press in the tile, and one that cannot go on now is refused, never
// done later. One that only looks something up the tile may ask for by itself, and it is done while the person looks at the
// tile: otherwise it waits until they do. Whether the person agreed to any of it, the hub decides once more.
//
// What a tile's code is told is for its developer, the agent, and stays English.

import { cameInByItself } from '../parts/focus-guard.ts';
import { t } from '../i18n/index.ts';
import { HubError, type QueryParam } from '../server/index.ts';
import { leaves } from './frame-presses.ts';
import type { FrameTalk, Said } from './frame-talk.ts';
import { pressedOn } from './frames.ts';
import { inView } from './in-view.ts';

/** So long after a press in the tile it may change something: one press may do several things, one after the other. */
const PRESS_COUNTS_MS = 10_000;
/**
 * The press that opened the tile looks like one in it for some seconds, and the browser does not say which it was. What a tile
 * wants to change so soon after it began comes from no press in it: nobody is that quick, and a tile that does something by
 * itself does it then. A longer wait would keep the person's own first press from working.
 */
const BEGINS_MS = 600;
/** How often a tile that waits to look something up is looked for. */
const LOOK_MS = 1000;
/** So many calls of the same action wait together, as of a tile that asks every few seconds; they get the same answer. */
const TOGETHER = 20;

// i18n-ignore
const NOT_HERE = 'This tile can do nothing outside of itself here: only its owner presses its buttons, on their own board. board.actions and board.canStart say whether.';
// i18n-ignore
const BAD_INPUT = 'board.run takes the values of an action by name: text, numbers, true, false or null.';
// i18n-ignore
const NOT_ALLOWED = 'The person has not allowed the actions of this tile, or not all of them. The board asks them; board.onActions says when they work.';
// i18n-ignore
const SWITCHED_OFF = 'The person switched the actions of this tile off.';
// i18n-ignore
const AWAY = 'The workspace is not there now, so nothing was done, and nothing will be later. board.onActions says when it is back.';
// i18n-ignore
const REPLACED = 'Another call of the same action came before anybody looked at the tile.';
// i18n-ignore
const NO_PRESS = 'The board did not do this: an action that changes something goes on only right after the person pressed, tapped or typed in this tile. Call board.run in a click, change or submit handler.';
// i18n-ignore
const NO_PRESS_START = 'The board did not start this: board.start works only right after the person pressed, tapped or typed in this tile. Call it in a click handler.';

type Id = number | string;

/** Calls of one action that look something up, until the person looks at the tile. */
interface Waiting {
  input: Record<string, QueryParam>;
  ids: Id[];
}

export interface FrameActions {
  /** The tile was given what it shows: from here on a person can press in it. */
  begins: () => void;
  run: (talk: FrameTalk, message: Said<'board:run'>) => void;
  /** The frame is gone. */
  stop: () => void;
}

/** By what of its frame shows: on a phone the board cuts it below the last line. */
const isLookedAt = (frame: HTMLElement) => inView(frame.parentElement ?? frame);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The actions that one frame asks for, for as long as its document lives. */
export function frameActions(): FrameActions {
  const waiting = new Map<string, Waiting>();
  let pressedAt = -Infinity;
  let begunAt = Infinity;
  let clock: number | undefined;
  const stop = () => {
    window.clearInterval(clock);
    clock = undefined;
    waiting.clear();
  };

  const refuse = ({ post }: FrameTalk, ids: readonly Id[], code: string, error: string) => {
    for (const id of ids) post({ type: 'board:run-result', id, ok: false, error, code });
  };

  const ask = (talk: FrameTalk, name: string, { input, ids }: Waiting) => {
    const { source, dataKey, post } = talk;
    source.run!(dataKey, name, input).then(
      (answer) => ids.forEach((id) => post({ type: 'board:run-result', id, ok: true, answer })),
      (error: unknown) => refuse(talk, ids, error instanceof HubError ? error.code : 'unreachable', error instanceof Error ? error.message : String(error)),
    );
  };

  /** Does what waits, once the person looks at the tile and its actions work; refuses it once they do not. */
  const look = (talk: FrameTalk) => {
    const state = talk.now().does?.actions?.state;
    const frame = talk.element();
    if (state === 'away' || (state === 'ready' && !(frame && isLookedAt(frame)))) return;
    for (const [name, one] of [...waiting]) {
      waiting.delete(name);
      if (state !== 'ready') {
        refuse(talk, one.ids, 'not_allowed', state === 'off' ? SWITCHED_OFF : NOT_ALLOWED);
        continue;
      }
      for (const id of one.ids) talk.post({ type: 'board:run-waits', id, waiting: false });
      ask(talk, name, one);
    }
    stop();
  };

  const wait = (talk: FrameTalk, name: string, id: Id, input: Waiting['input']) => {
    talk.post({ type: 'board:run-waits', id, waiting: true });
    const before = waiting.get(name);
    if (before && same(before.input, input)) {
      before.ids.push(id);
      if (before.ids.length > TOGETHER) refuse(talk, [before.ids.shift()!], 'replaced', REPLACED);
    } else {
      if (before) refuse(talk, before.ids, 'replaced', REPLACED);
      waiting.set(name, { input, ids: [id] });
    }
    clock ??= window.setInterval(() => look(talk), LOOK_MS);
  };

  const run: FrameActions['run'] = (talk, { id, name, input }) => {
    const { source, element, now } = talk;
    const no = (code: string, error: string) => refuse(talk, [id], code, error);
    const { does, onRuntimeError } = now();
    const frame = element();
    if (!does?.actions || !source.run || !frame) return no('not_here', NOT_HERE);
    const { state, can } = does.actions;
    const action = Object.hasOwn(can, name) ? can[name] : undefined;
    // i18n-ignore
    if (!action) return no('unknown_action', `This tile has no action "${name}" in its widget.json.`);
    if (input === null) return no('invalid_input', BAD_INPUT);
    const pressed = pressedOn(frame) && (performance.now() - begunAt >= BEGINS_MS || !cameInByItself(frame));
    if (pressed) pressedAt = performance.now();
    if (state === 'waiting' || state === 'off') {
      // Not at the press that opened the tile, which looks like one in it.
      if (state === 'waiting' && does.onAllow && pressed && !cameInByItself(frame)) {
        leaves(frame);
        does.onAllow();
      }
      return no('not_allowed', state === 'off' ? SWITCHED_OFF : NOT_ALLOWED);
    }
    if (action.reads) return state === 'ready' && isLookedAt(frame) ? ask(talk, name, { input, ids: [id] }) : wait(talk, name, id, input);
    if (performance.now() - pressedAt > PRESS_COUNTS_MS) {
      onRuntimeError(
        t('A button did nothing. The board does what changes something outside of a tile only right after you pressed, tapped or typed in it. Run such an action in a click, change or submit handler.'),
        '',
      );
      return no('no_press', NO_PRESS);
    }
    if (state === 'away') return no('workspace_away', AWAY);
    ask(talk, name, { input, ids: [id] });
  };

  return { begins: () => void (begunAt = performance.now()), run, stop };
}

/** The tile's own refresh, or the page's window that starts its jobs, at a press in it. */
export function startOwn({ element, now, post }: FrameTalk, { id, what }: Said<'board:start'>): void {
  const refuse = (code: string, error: string) => post({ type: 'board:start-result', id, ok: false, error, code });
  const { does } = now();
  const frame = element();
  if (!does?.starts.includes(what) || !frame) return refuse('not_here', NOT_HERE);
  if (!pressedOn(frame)) return refuse('no_press', NO_PRESS_START);
  if (what !== 'refresh') leaves(frame);
  const why = does.onStart(what);
  if (why !== null) return refuse('not_now', why);
  post({ type: 'board:start-result', id, ok: true });
}
